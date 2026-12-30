import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { PrismaClient, type Prisma } from '../src/generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { hashSync, truncates } from 'bcryptjs';
import { guestUsernameForLibrary, libraryNameToSlug } from '../src/lib/library';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

const libraries = [
    ['Pottsboro, TX', 'admin_pottsboro'],
    ['Salem City, UT', 'admin_salem'],
    ['Public AI', 'superadmin'],
    ['Tremonton, UT', 'admin_tremonton'],
    ['Sussex County, NJ', 'admin_sussex'],
    ['Osterville, MA', 'admin_osterville'],
    ['Salt Lake City, UT', 'admin_slc'],
    ['Grapevine, TX', 'admin_grapevine'],
    ['Jessamine County, KY', 'admin_jessamine'],
    ['Adams Public Library, IN', 'admin_adams'],
    ['Fort Worth, TX', 'admin_fortworth'],
] as const;

class SeedConfigError extends Error {}

function requiredPassword(key: string) {
    const password = process.env[key];
    if (!password?.trim() || ['admin123', 'patron123'].includes(password.trim()) || truncates(password)) {
        throw new SeedConfigError(`Set ${key} to a non-default password of at most 72 bytes.`);
    }
    return password;
}

async function main() {
    const guests = [
        ['Guest', 'guest'],
        ...libraries.map(([name]) => [name, guestUsernameForLibrary(name)]),
    ];
    const usernames = [...libraries, ...guests].map(([, username]) => username);
    const existing = await prisma.user.findMany({
        where: { username: { in: [...usernames, 'patron'] } },
        select: { username: true },
    });
    const present = new Set(existing.map(user => user.username));

    // Validate all credentials before hashing or writing any rows.
    const staffPasswords = new Set<string>();
    const users: (Omit<Prisma.UserCreateManyInput, 'passwordHash'> & { password: string })[] = [];
    for (const [library, username] of libraries) {
        if (present.has(username)) continue;
        const superAdmin = username === 'superadmin';
        const key = superAdmin ? 'SUPER_ADMIN_PASSWORD' : `ADMIN_PASSWORD_${libraryNameToSlug(library)}`;
        const password = requiredPassword(key);
        if (staffPasswords.has(password)) {
            throw new SeedConfigError(`Set a unique password for ${key}.`);
        }
        staffPasswords.add(password);
        users.push({
            username, library, password, role: superAdmin ? 'SUPER_ADMIN' : 'ADMIN',
            credits: superAdmin ? 9999 : 1750,
        });
    }

    if (process.env.SEED_TEST_PATRON === 'true' && !present.has('patron')) {
        if (process.env.VERCEL_ENV === 'production' || process.env.SEED_TARGET === 'production') {
            throw new SeedConfigError('Cannot seed a test patron in production.');
        }
        users.push({
            username: 'patron', library: 'Pottsboro, TX', role: 'PATRON', credits: 100,
            password: requiredPassword('PATRON_PASSWORD'),
        });
    }

    for (const [library, username] of guests) {
        if (present.has(username)) continue;
        users.push({ username, library, role: 'GUEST', credits: 100, password: randomBytes(32).toString('hex') });
    }

    await prisma.$transaction([
        prisma.library.createMany({
            data: libraries.map(([name]) => ({ name, weeklyPool: 1750, poolRemaining: 1750 })),
            skipDuplicates: true,
        }),
        prisma.user.createMany({
            data: users.map(({ password, ...user }) => ({
                ...user, passwordHash: hashSync(password, 10), status: 'APPROVED',
            })),
            skipDuplicates: true,
        }),
    ]);
    console.log('Seed complete.');
}

main()
    .catch(error => {
        console.error(error instanceof SeedConfigError ? error.message : 'Database seed failed.');
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
