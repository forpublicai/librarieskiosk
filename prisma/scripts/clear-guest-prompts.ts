// npx tsx prisma/scripts/clear-guest-prompts.ts [--apply]
import 'dotenv/config';
import { prisma } from '@/lib/db';

async function main() {
    const where = { user: { role: 'GUEST' }, prompt: { not: '' } } as const;
    if (!process.argv.includes('--apply')) {
        console.log('Dry run. Guest prompts to clear:', {
            usageLogs: await prisma.usageLog.count({ where }),
            mediaSessions: await prisma.mediaSession.count({ where }),
        });
        return;
    }

    const data = { prompt: '' };
    const [usage, media] = await prisma.$transaction([
        prisma.usageLog.updateMany({ where, data }),
        prisma.mediaSession.updateMany({ where, data }),
    ]);
    console.log('Guest prompts cleared:', { usageLogs: usage.count, mediaSessions: media.count });
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => prisma.$disconnect());
