import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  type Request as ExpressRequest,
  type Response as ExpressResponse,
} from 'express';
import { ConfigService } from '@nestjs/config';
import { ClientsService } from 'src/clients/clients.service';
import { Public } from 'src/public.decorator';
import { SessionService } from 'src/session/session.service';
import { UsersService } from 'src/users/users.service';
import { type AuthedRequest } from '../access/access.guard';
import { AuthCodeService } from '../auth-code/auth-code.service';
import { AuthService } from '../auth.service';
import { findAnyRefreshCookie, setRefreshCookie } from '../cookie/cookies';
import { TokenService } from '../token/token.service';
import { TotpService } from '../totp/totp.service';
import { VerifiedOptional } from '../verified/verified.guard';
import { OAuthService } from './oauth.service';

interface AuthorizeQuery {
  client_id?: string;
  client_key?: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  state?: string;
  scope?: string;
}

interface TokenBody {
  grant_type: string;
  code: string;
  redirect_uri: string;
  code_verifier: string;
  client_id?: string;
  client_key?: string;
}

interface ConsentBody {
  client_id: string;
  redirect_uri: string;
  scope: string;
  state?: string;
  code_challenge: string;
  code_challenge_method: string;
  approved: boolean;
}

@Controller('auth')
export class OAuthController {
  constructor(
    private readonly authCodeService: AuthCodeService,
    private readonly oauthService: OAuthService,
    private readonly authService: AuthService,
    private readonly clientsService: ClientsService,
    private readonly usersService: UsersService,
    private readonly sessionService: SessionService,
    private readonly totpService: TotpService,
    private readonly tokenService: TokenService,
    private readonly config: ConfigService,
  ) {}

  /**
   * SSO link — called via form POST from IAM after login.
   * Because this is a browser navigation (form POST), api.localhost is the
   * top-level site, so the Set-Cookie lands in the unpartitioned jar and is
   * visible to subsequent same-origin requests (including GET /auth/authorize).
   *
   * This works around Firefox's Total Cookie Protection, which partitions
   * cookies set via cross-site fetch (iam.localhost → api.localhost) so they
   * are NOT visible when the browser later navigates to api.localhost directly.
   */
  @Public()
  @Post('sso-link')
  @HttpCode(HttpStatus.FOUND)
  async ssoLink(
    @Body() body: Record<string, string>,
    @Req() req: ExpressRequest,
    @Res() res: ExpressResponse,
  ) {
    const { accessToken, oauthParams } = body ?? {};

    if (!accessToken || !oauthParams) {
      return res.status(HttpStatus.BAD_REQUEST).send('Missing required fields');
    }

    try {
      const payload = await this.tokenService.verifyAccess(accessToken);

      // Reject MFA-pending tokens — the user hasn't finished 2FA yet.
      if (payload.mfa === 'pending') {
        const iamUrl = this.config.get<string>('email.appBaseUrl');
        return res.redirect(`${iamUrl}/login`);
      }

      // The JWT signature alone is not enough: a token whose session was
      // revoked (logout, password reset, admin revoke) must not be upgraded
      // into a fresh long-lived session. Same liveness rule as AccessGuard.
      const source = await this.sessionService.findActive(
        payload.sid,
        payload.aud,
      );
      if (!source || source.userId !== payload.sub) {
        const iamUrl = this.config.get<string>('email.appBaseUrl');
        return res.redirect(`${iamUrl}/login`);
      }

      // Create a new session for this user. createSession internally revokes
      // any existing session for the same user/client/device before inserting,
      // so there is no session leak from the login-time session.
      // Carry mfaVerifiedAt over from the source session (stamped by
      // /auth/2fa/verify-login) so the /auth/authorize 2FA re-check passes
      // without bouncing to login — but never invent it.
      const ssoClient = await this.clientsService.resolveById(payload.aud);

      const { refreshToken, refreshExpiresAt } =
        await this.sessionService.createSession({
          userId: payload.sub,
          clientId: payload.aud,
          ip: req.ip,
          ua: req.headers['user-agent'] as string | undefined,
          mfaVerifiedAt: source.mfaVerifiedAt,
        });

      // Set the per-client cookie so this app's session doesn't clobber others.
      setRefreshCookie(res, refreshToken, refreshExpiresAt, ssoClient.key);

      // Decode oauth params and redirect to authorize.
      const params = JSON.parse(
        Buffer.from(
          oauthParams.replace(/-/g, '+').replace(/_/g, '/'),
          'base64',
        ).toString('utf-8'),
      ) as Record<string, string>;

      const authorizeUrl = new URL(
        '/auth/authorize',
        `${req.protocol}://${req.get('host')}`,
      );
      Object.entries(params).forEach(([key, value]) => {
        if (value) authorizeUrl.searchParams.set(key, String(value));
      });

      return res.redirect(authorizeUrl.toString());
    } catch {
      // Invalid token — redirect to IAM login without oauth params so the user
      // can start a fresh auth flow.
      const iamUrl = this.config.get<string>('email.appBaseUrl');
      return res.redirect(`${iamUrl}/login`);
    }
  }

  /**
   * OAuth2 Authorization endpoint
   * Validates request and redirects to consent or back to client with code
   */
  @Public()
  @Get('authorize')
  async authorize(
    @Query() query: AuthorizeQuery,
    @Req() req: AuthedRequest,
    @Res() res: ExpressResponse,
  ) {
    // Resolve client by key or id
    let clientId: string;
    let clientName: string | undefined;
    try {
      if (query.client_key) {
        const client = await this.clientsService.resolveByKey(query.client_key);
        clientId = client.id;
        clientName = client.name;
      } else if (query.client_id) {
        clientId = query.client_id;
        // If only client_id is provided, we'll need to fetch the name later if needed
      } else {
        throw new BadRequestException(
          'Either client_id or client_key is required',
        );
      }
    } catch (error) {
      return res.status(HttpStatus.BAD_REQUEST).json({
        error: 'invalid_client',
        error_description:
          error instanceof Error ? error.message : 'Invalid client',
      });
    }

    // Validate the authorization request
    const validation = await this.oauthService.validateAuthorizationRequest({
      clientId,
      redirectUri: query.redirect_uri,
      responseType: query.response_type,
      codeChallenge: query.code_challenge,
      codeChallengeMethod: query.code_challenge_method,
      scope: query.scope,
      state: query.state,
    });

    if (!validation.valid) {
      // Never redirect on a failed validation: the redirect_uri may be the
      // very thing that failed (unregistered), which would make this an
      // open redirect.
      return res.status(HttpStatus.BAD_REQUEST).json({
        error: validation.error,
        error_description: validation.errorDescription,
      });
    }

    // Check if user is authenticated — accept any sh_refresh* cookie (per-client or legacy)
    const anyRefreshCookie = findAnyRefreshCookie(req.cookies);

    if (!req.user && !anyRefreshCookie) {
      // User not logged in - redirect to login with oauth params
      const oauthParams = Buffer.from(JSON.stringify(query)).toString(
        'base64url',
      );
      const iamUrl = this.config.get<string>('email.appBaseUrl');
      const loginUrl = new URL(`${iamUrl}/login`);
      loginUrl.searchParams.set('oauth_params', oauthParams);
      if (clientName) {
        loginUrl.searchParams.set('client', clientName);
      }
      return res.redirect(loginUrl.toString());
    }

    // If we have refresh cookie but no req.user, verify the refresh token
    let userId: string;
    let refreshSession: Awaited<
      ReturnType<typeof this.sessionService.validateRefreshToken>
    > = null;
    if (req.user) {
      userId = req.user.userId;
    } else {
      // Verify refresh token against the database
      const refreshToken = anyRefreshCookie!;

      try {
        refreshSession =
          await this.sessionService.validateRefreshToken(refreshToken);

        if (!refreshSession) {
          // Invalid or expired refresh token, redirect to login
          const oauthParams = Buffer.from(JSON.stringify(query)).toString(
            'base64url',
          );
          const iamUrl = this.config.get<string>('email.appBaseUrl');
          const loginUrl = new URL(`${iamUrl}/login`);
          loginUrl.searchParams.set('oauth_params', oauthParams);
          if (clientName) {
            loginUrl.searchParams.set('client', clientName);
          }
          return res.redirect(loginUrl.toString());
        }

        userId = refreshSession.userId;
      } catch (err) {
        console.error('[OAuth] Error validating refresh token:', err);
        return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
          error: 'server_error',
          error_description: 'Failed to validate session',
        });
      }

      // Refresh cookie path bypasses the IAM login flow, so we must check
      // TOTP here. Only redirect to login if MFA has never been verified on
      // this session — once verified, it carries forward for the session lifetime.
      const has2fa = await this.totpService.isEnabled(userId);
      if (has2fa && !refreshSession.mfaVerifiedAt) {
        const oauthParams = Buffer.from(JSON.stringify(query)).toString(
          'base64url',
        );
        const iamUrl = this.config.get<string>('email.appBaseUrl');
        const loginUrl = new URL(`${iamUrl}/login`);
        loginUrl.searchParams.set('oauth_params', oauthParams);
        if (clientName) loginUrl.searchParams.set('client', clientName);
        return res.redirect(loginUrl.toString());
      }
    }

    // User is authenticated - check if consent is required
    const client = await this.clientsService.resolveById(clientId);
    const scope = query.scope || 'openid profile email';

    if (client.requiresConsent) {
      // Check if user has already granted consent
      const hasConsent = await this.oauthService.checkConsent(
        userId,
        clientId,
        scope,
      );

      if (!hasConsent) {
        // Redirect to consent page with client_id (not client_key)
        const consentParams = new URLSearchParams({
          ...query,
          client_id: clientId,
          client: client.name, // Include client name for display
        } as Record<string, string>);
        consentParams.delete('client_key'); // Remove client_key if present
        const iamUrl = this.config.get<string>('email.appBaseUrl');
        const consentUrl = `${iamUrl}/consent?${consentParams.toString()}`;
        return res.redirect(consentUrl);
      }
    }

    // No consent required or already granted - generate auth code
    const { code } = await this.authCodeService.create({
      userId: userId,
      clientId,
      redirectUri: query.redirect_uri,
      codeChallenge: query.code_challenge,
      scope,
    });

    // Redirect back to client with code
    const redirectUrl = this.oauthService.buildRedirectUrl(query.redirect_uri, {
      code,
      state: query.state || '',
    });

    return res.redirect(redirectUrl);
  }

  /**
   * OAuth2 Token endpoint
   * Exchanges authorization code for tokens using PKCE
   */
  @Public()
  @Post('token')
  @HttpCode(HttpStatus.OK)
  async token(
    @Body() body: TokenBody,
    @Req() req: ExpressRequest,
    @Res() res: ExpressResponse,
  ) {
    // Validate grant_type
    if (body.grant_type !== 'authorization_code') {
      return res.status(HttpStatus.BAD_REQUEST).json({
        error: 'unsupported_grant_type',
        error_description: 'Only authorization_code grant type is supported',
      });
    }

    // Resolve client by key or id
    let clientId: string;
    let clientKey: string;
    try {
      if (body.client_key) {
        const client = await this.clientsService.resolveByKey(body.client_key);
        clientId = client.id;
        clientKey = client.key;
      } else if (body.client_id) {
        const client = await this.clientsService.resolveById(body.client_id);
        clientId = client.id;
        clientKey = client.key;
      } else {
        throw new BadRequestException(
          'Either client_id or client_key is required',
        );
      }
    } catch (error) {
      return res.status(HttpStatus.BAD_REQUEST).json({
        error: 'invalid_client',
        error_description:
          error instanceof Error ? error.message : 'Invalid client',
      });
    }

    try {
      // Consume the authorization code (validates PKCE and creates session)
      const { sessionId, userId, scope, refreshToken, refreshExpiresAt } =
        await this.authCodeService.consume({
          code: body.code,
          codeVerifier: body.code_verifier,
          clientId,
          redirectUri: body.redirect_uri,
          ip: req.ip,
          ua: req.headers['user-agent'],
        });

      // Ensure user is a member of this client (auto-join with default role)
      await this.oauthService.ensureClientMembership(userId, clientId);

      // Merchant clients are invite-only (ensureClientMembership won't
      // auto-join them): refuse a token for a user with no role there.
      if (!(await this.authService.hasClientAccess(userId, clientId))) {
        await this.sessionService.revoke(sessionId);
        return res.status(HttpStatus.FORBIDDEN).json({
          error: 'access_denied',
          error_description: 'Not a member of this client',
        });
      }

      // Set per-client cookie so this app's session doesn't clobber other apps.
      setRefreshCookie(res, refreshToken, refreshExpiresAt, clientKey);

      // Check if 2FA is enabled for this user
      const has2fa = await this.totpService.isEnabled(userId);

      // Issue tokens using the created session
      const tokens = await this.authService.issueTokens(
        userId,
        {
          clientId,
          sessionId, // Reuse the session created by consume
          ip: req.ip,
          ua: req.headers['user-agent'],
        },
        { mfaPending: has2fa },
      );

      // Return OAuth2 token response
      return res.json({
        access_token: tokens.accessToken,
        token_type: 'Bearer',
        expires_in: tokens.accessTokenExpiresIn,
        scope: scope || 'openid profile email',
        requires_2fa: has2fa,
        // Optional: refresh_token if implementing refresh grant
        // Optional: id_token if implementing OIDC
      });
    } catch (error) {
      return res.status(HttpStatus.BAD_REQUEST).json({
        error: 'invalid_grant',
        error_description:
          error instanceof Error ? error.message : 'Invalid authorization code',
      });
    }
  }

  /**
   * OAuth2 Consent endpoint
   * Handles user consent approval/denial
   */
  @VerifiedOptional()
  @Post('consent')
  @HttpCode(HttpStatus.OK)
  async consent(@Body() body: ConsentBody, @Req() req: AuthedRequest) {
    if (!req.user) {
      throw new UnauthorizedException('User not authenticated');
    }

    // Same checks as /auth/authorize: the client must exist, redirect_uri
    // must be one of its registered URIs, and PKCE must be S256. Without
    // this, consent mints codes (or deny-redirects) to arbitrary URLs.
    const validation = await this.oauthService.validateAuthorizationRequest({
      clientId: body.client_id,
      redirectUri: body.redirect_uri,
      responseType: 'code',
      codeChallenge: body.code_challenge,
      codeChallengeMethod: body.code_challenge_method,
      scope: body.scope,
      state: body.state,
    });
    if (!validation.valid) {
      throw new BadRequestException(
        validation.errorDescription ?? 'Invalid authorization request',
      );
    }

    const scope = body.scope || 'openid profile email';

    if (body.approved) {
      // User approved - grant consent
      await this.oauthService.grantConsent(
        req.user.userId,
        body.client_id,
        scope,
      );

      // Generate authorization code
      const { code } = await this.authCodeService.create({
        userId: req.user.userId,
        clientId: body.client_id,
        redirectUri: body.redirect_uri,
        codeChallenge: body.code_challenge,
        scope,
      });

      // Build redirect URL with code
      const redirectUrl = this.oauthService.buildRedirectUrl(
        body.redirect_uri,
        {
          code,
          state: body.state || '',
        },
      );

      return { redirect_url: redirectUrl };
    } else {
      // User denied - redirect with error
      const redirectUrl = this.oauthService.buildRedirectUrl(
        body.redirect_uri,
        {
          error: 'access_denied',
          error_description: 'User denied consent',
          state: body.state || '',
        },
      );

      return { redirect_url: redirectUrl };
    }
  }
}
