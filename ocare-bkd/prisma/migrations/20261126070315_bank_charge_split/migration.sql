-- AlterTable
ALTER TABLE `WithdrawHistory` ADD COLUMN `marzCharge` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `platformShare` DECIMAL(10, 2) NOT NULL DEFAULT 0;
