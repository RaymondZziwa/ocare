-- AlterTable
ALTER TABLE `Company` ADD COLUMN `accentColor` VARCHAR(191) NULL DEFAULT '#2F52A2',
    ADD COLUMN `brandName` VARCHAR(191) NULL DEFAULT 'MegaPOS',
    ADD COLUMN `location` VARCHAR(191) NULL,
    ADD COLUMN `mapUrl` VARCHAR(191) NULL,
    ADD COLUMN `momoServiceCharge` INTEGER NOT NULL DEFAULT 800,
    ADD COLUMN `ownerReportEmails` TEXT NULL,
    ADD COLUMN `ownerReportLastSent` VARCHAR(191) NULL,
    ADD COLUMN `ownerReportTime` VARCHAR(191) NULL DEFAULT '21:00',
    ADD COLUMN `primaryColor` VARCHAR(191) NULL DEFAULT '#0F3A89',
    ADD COLUMN `receiptFooter` TEXT NULL,
    ADD COLUMN `requireShift` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `tagline` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Purchase` ADD COLUMN `purchaseOrderId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `SaleItem` ADD COLUMN `packId` VARCHAR(191) NULL,
    ADD COLUMN `packName` VARCHAR(191) NULL,
    ADD COLUMN `packQty` DOUBLE NULL;

-- AlterTable
ALTER TABLE `ShopSale` ADD COLUMN `changeGiven` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `payments` JSON NULL,
    ADD COLUMN `shiftId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `items` ADD COLUMN `barcode` VARCHAR(191) NULL,
    ADD COLUMN `controlled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `genericName` VARCHAR(191) NULL,
    ADD COLUMN `quickKey` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `pos_momo_payments` (
    `id` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(191) NOT NULL,
    `marzUuid` VARCHAR(191) NULL,
    `phone` VARCHAR(191) NOT NULL,
    `network` VARCHAR(191) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `serviceCharge` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `charged` DECIMAL(12, 2) NOT NULL,
    `status` ENUM('PENDING', 'SUCCESSFUL', 'FAILED', 'PAID_SALE_FAILED') NOT NULL DEFAULT 'PENDING',
    `failureReason` VARCHAR(191) NULL,
    `storeId` VARCHAR(191) NOT NULL,
    `cashierId` VARCHAR(191) NOT NULL,
    `salePayload` JSON NOT NULL,
    `saleId` VARCHAR(191) NULL,
    `providerRef` VARCHAR(191) NULL,
    `rawCallback` JSON NULL,
    `completedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `pos_momo_payments_reference_key`(`reference`),
    UNIQUE INDEX `pos_momo_payments_marzUuid_key`(`marzUuid`),
    UNIQUE INDEX `pos_momo_payments_saleId_key`(`saleId`),
    INDEX `pos_momo_payments_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `pos_momo_payments_storeId_createdAt_idx`(`storeId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `wallet_ledger` (
    `id` VARCHAR(191) NOT NULL,
    `walletId` VARCHAR(191) NOT NULL,
    `type` ENUM('CREDIT', 'DEBIT') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `balanceAfter` DECIMAL(12, 2) NOT NULL,
    `description` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(191) NOT NULL,
    `saleId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `wallet_ledger_reference_key`(`reference`),
    INDEX `wallet_ledger_walletId_createdAt_idx`(`walletId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cash_shifts` (
    `id` VARCHAR(191) NOT NULL,
    `storeId` VARCHAR(191) NOT NULL,
    `cashierId` VARCHAR(191) NOT NULL,
    `status` ENUM('OPEN', 'CLOSED') NOT NULL DEFAULT 'OPEN',
    `openingFloat` DECIMAL(12, 2) NOT NULL,
    `openedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `closedAt` DATETIME(3) NULL,
    `expectedCash` DECIMAL(12, 2) NULL,
    `countedCash` DECIMAL(12, 2) NULL,
    `variance` DECIMAL(12, 2) NULL,
    `cashDrops` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `notes` TEXT NULL,
    `handedOverToId` VARCHAR(191) NULL,
    `totals` JSON NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `cash_shifts_storeId_status_idx`(`storeId`, `status`),
    INDEX `cash_shifts_cashierId_status_idx`(`cashierId`, `status`),
    INDEX `cash_shifts_openedAt_idx`(`openedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rx_dispensings` (
    `id` VARCHAR(191) NOT NULL,
    `saleId` VARCHAR(191) NOT NULL,
    `patientName` VARCHAR(191) NULL,
    `patientPhone` VARCHAR(191) NULL,
    `prescriber` VARCHAR(191) NULL,
    `facility` VARCHAR(191) NULL,
    `prescriptionDate` DATETIME(3) NULL,
    `imagePath` VARCHAR(191) NULL,
    `skippedReason` VARCHAR(191) NULL,
    `hasControlled` BOOLEAN NOT NULL DEFAULT false,
    `dispensedBy` VARCHAR(191) NOT NULL,
    `dispensedByName` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `rx_dispensings_saleId_key`(`saleId`),
    INDEX `rx_dispensings_createdAt_idx`(`createdAt`),
    INDEX `rx_dispensings_hasControlled_createdAt_idx`(`hasControlled`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rx_dispensing_items` (
    `id` VARCHAR(191) NOT NULL,
    `dispensingId` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `itemName` VARCHAR(191) NOT NULL,
    `batchNumber` VARCHAR(191) NULL,
    `quantity` DOUBLE NOT NULL,
    `controlled` BOOLEAN NOT NULL DEFAULT false,

    INDEX `rx_dispensing_items_itemId_idx`(`itemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `drug_interactions` (
    `id` VARCHAR(191) NOT NULL,
    `drugA` VARCHAR(191) NOT NULL,
    `drugB` VARCHAR(191) NOT NULL,
    `severity` ENUM('MAJOR', 'MODERATE', 'MINOR') NOT NULL DEFAULT 'MODERATE',
    `note` TEXT NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `drug_interactions_drugA_drugB_key`(`drugA`, `drugB`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `item_packs` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `factor` DOUBLE NOT NULL,
    `sellingPrice` DECIMAL(10, 2) NULL,
    `wholesalePrice` DECIMAL(10, 2) NULL,
    `barcode` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `item_packs_barcode_idx`(`barcode`),
    UNIQUE INDEX `item_packs_itemId_name_key`(`itemId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_orders` (
    `id` VARCHAR(191) NOT NULL,
    `number` VARCHAR(191) NOT NULL,
    `supplierId` VARCHAR(191) NOT NULL,
    `storeId` VARCHAR(191) NOT NULL,
    `status` ENUM('DRAFT', 'SENT', 'PARTIAL', 'RECEIVED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `notes` TEXT NULL,
    `expectedDate` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `sentAt` DATETIME(3) NULL,
    `sentVia` VARCHAR(191) NULL,
    `total` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `purchase_orders_number_key`(`number`),
    INDEX `purchase_orders_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `purchase_orders_supplierId_idx`(`supplierId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_order_items` (
    `id` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `quantity` DOUBLE NOT NULL,
    `unitCost` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `receivedQty` DOUBLE NOT NULL DEFAULT 0,
    `note` VARCHAR(191) NULL,

    INDEX `purchase_order_items_orderId_idx`(`orderId`),
    INDEX `purchase_order_items_itemId_idx`(`itemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `items_barcode_idx` ON `items`(`barcode`);

-- AddForeignKey
ALTER TABLE `Purchase` ADD CONSTRAINT `Purchase_purchaseOrderId_fkey` FOREIGN KEY (`purchaseOrderId`) REFERENCES `purchase_orders`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ShopSale` ADD CONSTRAINT `ShopSale_shiftId_fkey` FOREIGN KEY (`shiftId`) REFERENCES `cash_shifts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `pos_momo_payments` ADD CONSTRAINT `pos_momo_payments_saleId_fkey` FOREIGN KEY (`saleId`) REFERENCES `ShopSale`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wallet_ledger` ADD CONSTRAINT `wallet_ledger_walletId_fkey` FOREIGN KEY (`walletId`) REFERENCES `Wallet`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_shifts` ADD CONSTRAINT `cash_shifts_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `stores`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_shifts` ADD CONSTRAINT `cash_shifts_cashierId_fkey` FOREIGN KEY (`cashierId`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rx_dispensings` ADD CONSTRAINT `rx_dispensings_saleId_fkey` FOREIGN KEY (`saleId`) REFERENCES `ShopSale`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rx_dispensing_items` ADD CONSTRAINT `rx_dispensing_items_dispensingId_fkey` FOREIGN KEY (`dispensingId`) REFERENCES `rx_dispensings`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rx_dispensing_items` ADD CONSTRAINT `rx_dispensing_items_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `item_packs` ADD CONSTRAINT `item_packs_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_supplierId_fkey` FOREIGN KEY (`supplierId`) REFERENCES `Supplier`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `stores`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `employees`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_order_items` ADD CONSTRAINT `purchase_order_items_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `purchase_orders`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_order_items` ADD CONSTRAINT `purchase_order_items_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
