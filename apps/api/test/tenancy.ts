// Tenant setups for multi-tenancy tests. A tenant is a client row with an
// admin (role key "admin", the default admin perms) and a member (role key
// "client", the perms real customers get). Staff are admins of a first-party
// client, which is what RolesService.isGenuineStaff checks.
import { schema, type Db } from '@site-haus/db';
import {
  assignRole,
  createClient,
  createRole,
  createUser,
  type ClientRow,
  type UserRow,
} from '@site-haus/testing';
import {
  ALL_PERMISSIONS_WITH_MODULES,
  DEFAULT_ROLE_PERMS,
  getModulesForSeed,
} from '@site-haus/validation/core/perms';
import { type TestApp } from './app';
import { bearer } from './auth';

export type TestUser = UserRow & { password: string };
export type Tenant = { client: ClientRow; admin: TestUser; member: TestUser };

async function userWithRole(
  db: Db,
  client: ClientRow,
  key: string,
  perms: string[],
) {
  const user = await createUser(db);
  const role = await createRole(db, { clientId: client.id, key, perms });
  await assignRole(db, {
    userId: user.id,
    clientId: client.id,
    roleId: role.id,
  });
  return user;
}

export async function createTenant(db: Db, name?: string): Promise<Tenant> {
  await seedPermissionCatalog(db);
  const client = await createClient(db, name ? { name } : {});
  const admin = await userWithRole(
    db,
    client,
    'admin',
    DEFAULT_ROLE_PERMS.admin,
  );
  const member = await userWithRole(
    db,
    client,
    'client',
    DEFAULT_ROLE_PERMS.client,
  );
  return { client, admin, member };
}

export async function twoTenants(db: Db): Promise<{ a: Tenant; b: Tenant }> {
  return {
    a: await createTenant(db, 'Tenant A'),
    b: await createTenant(db, 'Tenant B'),
  };
}

export async function createStaff(
  db: Db,
): Promise<{ dashboard: ClientRow; staff: TestUser }> {
  await seedPermissionCatalog(db);
  const dashboard = await createClient(db, {
    name: 'Dashboard',
    firstParty: true,
  });
  const staff = await userWithRole(
    db,
    dashboard,
    'admin',
    DEFAULT_ROLE_PERMS.admin,
  );
  return { dashboard, staff };
}

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

export type Actor = {
  token: string;
  call(
    method: Method,
    path: string,
    opts?: { tenant?: ClientRow },
  ): ReturnType<TestApp['http']['get']>;
};

/** Logs user in through the app `via` once; call() then sends the same headers a real frontend would. */
export async function actor(
  t: TestApp,
  user: TestUser,
  via: ClientRow,
): Promise<Actor> {
  const res = await t.http
    .post('/auth/login')
    .set('x-client-key', via.key)
    .send({ email: user.email, password: user.password });
  if (res.status !== 200) {
    throw new Error(
      `actor login failed: ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  const token = res.body.accessToken as string;
  return {
    token,
    call(method, path, opts = {}) {
      let req = t.http[method](path)
        .set('Authorization', bearer(token))
        .set('x-client-key', via.key);
      if (opts.tenant) req = req.set('x-client-id', opts.tenant.id);
      return req;
    },
  };
}

/**
 * What the seed script does for a real database: every permission module
 * and the full permission catalog, so ClientsService.create and role perms
 * see production's reference data. permission_modules survives resetDb;
 * the catalog does not, so this runs once per test (it is idempotent).
 */
export async function seedPermissionCatalog(db: Db): Promise<void> {
  await db
    .insert(schema.permissionModulesTable)
    .values(getModulesForSeed())
    .onConflictDoNothing({ target: schema.permissionModulesTable.key });
  const modules = await db.select().from(schema.permissionModulesTable);
  const byKey = new Map(modules.map((m) => [m.key, m.id]));
  await db
    .insert(schema.permissionsCatalogTable)
    .values(
      ALL_PERMISSIONS_WITH_MODULES.map((p) => ({
        perm: p.perm,
        moduleId: byKey.get(p.module)!,
      })),
    )
    .onConflictDoNothing();
}
