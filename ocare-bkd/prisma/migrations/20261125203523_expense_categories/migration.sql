/*
  Warnings:

  - You are about to alter the column `category` on the `branch_expenses` table. The data in that column could be lost. The data in that column will be cast from `Enum(EnumId(5))` to `VarChar(100)`.

*/
-- AlterTable
ALTER TABLE `branch_expenses` ADD COLUMN `categoryId` VARCHAR(191) NULL,
    MODIFY `category` VARCHAR(100) NOT NULL;

-- CreateTable
CREATE TABLE `expense_categories` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `description` VARCHAR(191) NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `expense_categories_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `branch_expenses_categoryId_idx` ON `branch_expenses`(`categoryId`);

-- AddForeignKey
ALTER TABLE `branch_expenses` ADD CONSTRAINT `branch_expenses_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `expense_categories`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
