import { PrismaClient, UserRole } from '@prisma/client';
import { ROLE_PERMISSIONS } from '../src/shared/access/role-permissions';

const prisma = new PrismaClient();

function permissionData(name: string) {
  const [resource, action = 'read'] = name.split(':');
  return {
    name,
    description: `${resource} ${action}`,
    resource,
    action,
    isActive: true,
  };
}

export async function backfillUserPermissions(client: PrismaClient = prisma) {
  // Backfill: assign default permissions for users by role only when stored permissions are still null or empty
  for (const [roleName, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    await client.user.updateMany({
      where: {
        role: roleName as UserRole,
        OR: [{ permissions: null }, { permissions: '' }],
      },
      data: { permissions: JSON.stringify(permissions) },
    });
  }
}

async function main() {
  // Create Permission records (flat list)
  const allPerms = new Set<string>();
  Object.values(ROLE_PERMISSIONS).forEach((perms) => perms.forEach((p) => allPerms.add(p)));
  allPerms.delete('*');
  await prisma.permission.createMany({
    data: Array.from(allPerms, permissionData),
    skipDuplicates: true,
  });

  // Create Role records mapping to permissions
  for (const [roleName, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    await prisma.role.upsert({
      where: { name: roleName },
      update: { permissions: JSON.stringify(permissions) },
      create: { name: roleName, permissions: JSON.stringify(permissions), isActive: true },
    });
  }

  await backfillUserPermissions(prisma);

  console.log('RBAC roles/permissions seeded successfully');
}

if (require.main === module) {
  main().finally(async () => {
    await prisma.$disconnect();
  });
}
