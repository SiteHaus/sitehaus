import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  createCommentSchema,
  listCommentsQuerySchema,
  updateCommentSchema,
} from '@site-haus/validation/forms/comment';
import { AuthedRequest } from 'src/auth/access/access.guard';
import { RequirePerms } from 'src/auth/permission/require-perms.decorator';
import { ClientInRequest } from 'src/clients/client.guard';
import { RolesService } from 'src/roles/roles.service';
import { CommentsService } from './comments.service';

type Req_ = AuthedRequest & ClientInRequest;

@Controller('comments')
export class CommentsController {
  constructor(
    private readonly comments: CommentsService,
    private readonly roles: RolesService,
  ) {}

  @RequirePerms('comments:read')
  @Get()
  async list(@Req() req: Req_, @Query() query: unknown) {
    const parsed = listCommentsQuerySchema.parse(query);

    // Verify caller has access to the target entity
    const targetClientId = await this.comments.resolveTargetClientId(
      parsed.targetType,
      parsed.targetId,
    );
    // First-party (SiteHaus employees) can read comments on any client's resources
    if (
      !targetClientId ||
      (!req.client!.firstParty && targetClientId !== req.client!.id)
    ) {
      throw new ForbiddenException('Target not found or access denied');
    }

    const isEmployee = req.client!.firstParty;

    return this.comments.list(parsed, targetClientId, isEmployee);
  }

  @RequirePerms('comments:create')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(@Req() req: Req_, @Body() body: unknown) {
    const parsed = createCommentSchema.parse(body);

    // Verify caller has access to the target entity
    const targetClientId = await this.comments.resolveTargetClientId(
      parsed.targetType,
      parsed.targetId,
    );
    // First-party (SiteHaus employees) can comment on any client's resources
    if (
      !targetClientId ||
      (!req.client!.firstParty && targetClientId !== req.client!.id)
    ) {
      throw new ForbiddenException('Target not found or access denied');
    }

    const result = await this.comments.create(parsed, {
      userId: req.user!.userId,
      clientId: targetClientId,
      isFirstParty: req.client!.firstParty,
      ip: req.ip,
      ua: req.headers['user-agent'] as string | undefined,
    });

    if ('error' in result) throw new BadRequestException(result.error);
    return { comment: result };
  }

  @RequirePerms('comments:create')
  @Patch(':commentId')
  async update(
    @Req() req: Req_,
    @Param('commentId') commentId: string,
    @Body() body: unknown,
  ) {
    const { body: newBody } = updateCommentSchema.parse(body);

    // Resolve the owning client for correct audit context
    const existing = await this.comments.resolveCommentTarget(commentId);
    if (!existing) throw new NotFoundException('Comment not found');
    const auditClientId = existing.targetClientId ?? req.client!.id;

    const result = await this.comments.update(commentId, newBody, {
      userId: req.user!.userId,
      clientId: auditClientId,
      isFirstParty: req.client!.firstParty,
      ip: req.ip,
      ua: req.headers['user-agent'] as string | undefined,
    });

    if (!result) throw new NotFoundException('Comment not found');
    if ('error' in result) throw new ForbiddenException(result.error);
    return { comment: result };
  }

  @RequirePerms('comments:create')
  @Delete(':commentId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Req() req: Req_, @Param('commentId') commentId: string) {
    // Resolve the owning client for correct audit context
    const existing = await this.comments.resolveCommentTarget(commentId);
    if (!existing) throw new NotFoundException('Comment not found');
    const auditClientId = existing.targetClientId ?? req.client!.id;

    // Non-authors may only delete with comments:manage, and only within
    // their own tenant (staff: any) — same targetClientId rule as GET/POST.
    const sameTenant =
      !!existing.targetClientId &&
      (req.client!.firstParty || existing.targetClientId === req.client!.id);
    const canManage =
      sameTenant &&
      (
        await this.roles.permsForUserClient(req.user!.userId, req.client!.id)
      ).has('comments:manage');

    const result = await this.comments.remove(commentId, {
      userId: req.user!.userId,
      clientId: auditClientId,
      isFirstParty: req.client!.firstParty,
      canManage,
      ip: req.ip,
      ua: req.headers['user-agent'] as string | undefined,
    });

    if (!result) throw new NotFoundException('Comment not found');
    if (typeof result === 'object' && 'error' in result) {
      throw new ForbiddenException(result.error);
    }
  }
}
