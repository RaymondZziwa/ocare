-- AlterTable
ALTER TABLE `Batch` ADD COLUMN `clearanceSetAt` DATETIME(3) NULL,
    ADD COLUMN `preClearancePrice` DECIMAL(10, 2) NULL;

-- AlterTable
ALTER TABLE `Company` ADD COLUMN `assistantEnabled` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `reconLastRun` VARCHAR(191) NULL,
    ADD COLUMN `sweepChannelId` VARCHAR(191) NULL,
    ADD COLUMN `sweepEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `sweepKeepAmount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `sweepLastResult` TEXT NULL,
    ADD COLUMN `sweepLastSlot` VARCHAR(191) NULL,
    ADD COLUMN `sweepMinAmount` INTEGER NOT NULL DEFAULT 5000,
    ADD COLUMN `sweepTimes` VARCHAR(191) NULL,
    ADD COLUMN `sweepWalletId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `WithdrawHistory` ADD COLUMN `platformFee` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `scheduled` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `marz_reconciliations` (
    `id` VARCHAR(191) NOT NULL,
    `fromDate` VARCHAR(191) NOT NULL,
    `toDate` VARCHAR(191) NOT NULL,
    `checked` INTEGER NOT NULL DEFAULT 0,
    `matched` INTEGER NOT NULL DEFAULT 0,
    `fixed` INTEGER NOT NULL DEFAULT 0,
    `issueCount` INTEGER NOT NULL DEFAULT 0,
    `issues` JSON NULL,
    `error` TEXT NULL,
    `automatic` BOOLEAN NOT NULL DEFAULT false,
    `runBy` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `marz_reconciliations_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `supplier_returns` (
    `id` VARCHAR(191) NOT NULL,
    `number` VARCHAR(191) NOT NULL,
    `supplierId` VARCHAR(191) NULL,
    `storeId` VARCHAR(191) NOT NULL,
    `status` ENUM('DRAFT', 'SENT', 'CREDITED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `reason` VARCHAR(191) NULL,
    `notes` TEXT NULL,
    `totalCost` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `creditAmount` DECIMAL(12, 2) NULL,
    `createdBy` VARCHAR(191) NULL,
    `sentAt` DATETIME(3) NULL,
    `creditedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `supplier_returns_number_key`(`number`),
    INDEX `supplier_returns_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `supplier_return_items` (
    `id` VARCHAR(191) NOT NULL,
    `returnId` VARCHAR(191) NOT NULL,
    `batchId` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `quantity` DOUBLE NOT NULL,
    `unitCost` DECIMAL(10, 2) NOT NULL,

    INDEX `supplier_return_items_returnId_idx`(`returnId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_counts` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `storeId` VARCHAR(191) NOT NULL,
    `status` ENUM('OPEN', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
    `notes` TEXT NULL,
    `createdBy` VARCHAR(191) NULL,
    `completedBy` VARCHAR(191) NULL,
    `completedAt` DATETIME(3) NULL,
    `summary` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `stock_counts_storeId_status_idx`(`storeId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_count_lines` (
    `id` VARCHAR(191) NOT NULL,
    `countId` VARCHAR(191) NOT NULL,
    `batchId` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `counted` DOUBLE NOT NULL DEFAULT 0,
    `systemQty` DOUBLE NULL,
    `countedBy` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `stock_count_lines_countId_batchId_key`(`countId`, `batchId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `assistant_usage` (
    `id` VARCHAR(191) NOT NULL,
    `employeeId` VARCHAR(191) NOT NULL,
    `day` VARCHAR(191) NOT NULL,
    `questions` INTEGER NOT NULL DEFAULT 0,
    `inputTokens` INTEGER NOT NULL DEFAULT 0,
    `outputTokens` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `assistant_usage_employeeId_day_key`(`employeeId`, `day`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `supplier_return_items` ADD CONSTRAINT `supplier_return_items_returnId_fkey` FOREIGN KEY (`returnId`) REFERENCES `supplier_returns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `supplier_return_items` ADD CONSTRAINT `supplier_return_items_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `Batch`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_count_lines` ADD CONSTRAINT `stock_count_lines_countId_fkey` FOREIGN KEY (`countId`) REFERENCES `stock_counts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_count_lines` ADD CONSTRAINT `stock_count_lines_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `Batch`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
