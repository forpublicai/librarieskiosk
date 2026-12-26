-- CreateTable
CREATE TABLE "LibraryResources" (
    "libraryId" TEXT NOT NULL,
    "notice" TEXT NOT NULL DEFAULT '',
    "links" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "LibraryResources_pkey" PRIMARY KEY ("libraryId")
);

-- AddForeignKey
ALTER TABLE "LibraryResources" ADD CONSTRAINT "LibraryResources_libraryId_fkey" FOREIGN KEY ("libraryId") REFERENCES "Library"("id") ON DELETE CASCADE ON UPDATE CASCADE;
