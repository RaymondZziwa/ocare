/*
  Warnings:

  - A unique constraint covering the columns `[offlineRef]` on the table `ShopSale` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE `ShopSale` ADD COLUMN `offlineRef` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` VARCHAR(191) NOT NULL,
    `employeeId` VARCHAR(191) NULL,
    `employeeName` VARCHAR(191) NULL,
    `roleName` VARCHAR(191) NULL,
    `action` VARCHAR(191) NOT NULL,
    `entity` VARCHAR(191) NOT NULL,
    `entityId` VARCHAR(191) NULL,
    `summary` TEXT NOT NULL,
    `details` JSON NULL,
    `ip` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `audit_logs_createdAt_idx`(`createdAt`),
    INDEX `audit_logs_action_createdAt_idx`(`action`, `createdAt`),
    INDEX `audit_logs_employeeId_createdAt_idx`(`employeeId`, `createdAt`),
    INDEX `audit_logs_entity_entityId_idx`(`entity`, `entityId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `daily_close_outs` (
    `id` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `storeId` VARCHAR(191) NOT NULL,
    `closedBy` VARCHAR(191) NOT NULL,
    `closedByName` VARCHAR(191) NOT NULL,
    `expectedCash` DECIMAL(12, 2) NOT NULL,
    `countedCash` DECIMAL(12, 2) NOT NULL,
    `variance` DECIMAL(12, 2) NOT NULL,
    `totals` JSON NOT NULL,
    `notes` TEXT NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `daily_close_outs_date_idx`(`date`),
    UNIQUE INDEX `daily_close_outs_storeId_date_key`(`storeId`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `refill_reminders` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `quantity` INTEGER NOT NULL DEFAULT 1,
    `intervalDays` INTEGER NOT NULL,
    `nextDueAt` DATETIME(3) NOT NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `lastNotifiedAt` DATETIME(3) NULL,
    `notes` VARCHAR(191) NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `refill_reminders_active_nextDueAt_idx`(`active`, `nextDueAt`),
    UNIQUE INDEX `refill_reminders_clientId_itemId_key`(`clientId`, `itemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `ShopSale_offlineRef_key` ON `ShopSale`(`offlineRef`);

-- AddForeignKey
ALTER TABLE `daily_close_outs` ADD CONSTRAINT `daily_close_outs_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `stores`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `refill_reminders` ADD CONSTRAINT `refill_reminders_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `refill_reminders` ADD CONSTRAINT `refill_reminders_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
