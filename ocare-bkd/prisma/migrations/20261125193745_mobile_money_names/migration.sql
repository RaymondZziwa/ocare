-- CreateTable
CREATE TABLE `mobile_money_names` (
    `phone` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NULL,
    `network` VARCHAR(191) NULL,
    `found` BOOLEAN NOT NULL DEFAULT false,
    `checkedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`phone`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
