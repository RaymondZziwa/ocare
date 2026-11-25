/*
  Warnings:

  - A unique constraint covering the columns `[providerUuid]` on the table `WithdrawHistory` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE `WithdrawChannel` ADD COLUMN `accountName` VARCHAR(191) NULL,
    ADD COLUMN `verifiedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `WithdrawHistory` ADD COLUMN `charge` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `failureReason` TEXT NULL,
    ADD COLUMN `initiatedBy` VARCHAR(191) NULL,
    ADD COLUMN `providerRef` VARCHAR(191) NULL,
    ADD COLUMN `providerUuid` VARCHAR(191) NULL,
    ADD COLUMN `rawResponse` JSON NULL,
    ADD COLUMN `type` ENUM('BANK_TRANSFER', 'MOBILE_MONEY') NULL;

-- CreateTable
CREATE TABLE `bill_payments` (
    `id` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(191) NOT NULL,
    `utilityCode` VARCHAR(191) NOT NULL,
    `meterNumber` VARCHAR(191) NOT NULL,
    `area` VARCHAR(191) NULL,
    `bouquetCode` VARCHAR(191) NULL,
    `customerName` VARCHAR(191) NULL,
    `phone` VARCHAR(191) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `charge` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `total` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `walletId` VARCHAR(191) NULL,
    `status` ENUM('PENDING', 'SUCCESSFUL', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `token` VARCHAR(191) NULL,
    `providerUuid` VARCHAR(191) NULL,
    `providerRef` VARCHAR(191) NULL,
    `platformRef` VARCHAR(191) NULL,
    `failureReason` TEXT NULL,
    `rawResponse` JSON NULL,
    `rawCallback` JSON NULL,
    `description` VARCHAR(191) NULL,
    `initiatedBy` VARCHAR(191) NULL,
    `completedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `bill_payments_reference_key`(`reference`),
    INDEX `bill_payments_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `bill_payments_utilityCode_meterNumber_idx`(`utilityCode`, `meterNumber`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `bill_accounts` (
    `id` VARCHAR(191) NOT NULL,
    `label` VARCHAR(191) NOT NULL,
    `utilityCode` VARCHAR(191) NOT NULL,
    `meterNumber` VARCHAR(191) NOT NULL,
    `area` VARCHAR(191) NULL,
    `bouquetCode` VARCHAR(191) NULL,
    `customerName` VARCHAR(191) NULL,
    `phone` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `bill_accounts_utilityCode_meterNumber_key`(`utilityCode`, `meterNumber`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `WithdrawHistory_providerUuid_key` ON `WithdrawHistory`(`providerUuid`);

-- CreateIndex
CREATE INDEX `WithdrawHistory_status_createdAt_idx` ON `WithdrawHistory`(`status`, `createdAt`);

-- AddForeignKey
ALTER TABLE `bill_payments` ADD CONSTRAINT `bill_payments_walletId_fkey` FOREIGN KEY (`walletId`) REFERENCES `Wallet`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
