import { Module } from '@nestjs/common';
import { ChannelController } from './channels/channel.controller';
import { ChannelService } from './channels/channel.service';
import { WalletService } from './wallets/wallet.service';
import { WalletController } from './wallets/wallet.controller';
import { FinanceController } from './payouts/finance.controller';
import { PayoutsService } from './payouts/payouts.service';
import { FinanceTransactionsService } from './payouts/transactions.service';
import { SweepService } from './payouts/sweep.service';
import { ReconciliationService } from './payouts/reconciliation.service';
import { TransferMailService } from './payouts/transfer-mail.service';

/**
 * Finance: wallets, withdraw channels, withdrawals (mobile money / bank), bill payments
 * and the transactions list. Marz (MarzClient, AppPaymentsService) comes from the global MobileModule.
 */
@Module({
  controllers: [ChannelController, WalletController, FinanceController],
  providers: [WalletService, ChannelService, PayoutsService, FinanceTransactionsService, SweepService, ReconciliationService, TransferMailService],
  exports: [ReconciliationService, PayoutsService, FinanceTransactionsService],
})
export class FinanceModule {}
