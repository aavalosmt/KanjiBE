-- AlterTable
ALTER TABLE "VocabularySet" ADD COLUMN "language" TEXT NOT NULL DEFAULT 'ja';

-- DropIndex
DROP INDEX "VocabularySet_topic_subtopic_key";

-- CreateIndex
CREATE UNIQUE INDEX "VocabularySet_language_topic_subtopic_key" ON "VocabularySet"("language", "topic", "subtopic");
