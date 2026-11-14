import { Module } from '@nestjs/common';
import { ClientController } from './customer.controller';
import { ClientService } from './customer.service';

@Module({
  controllers: [ClientController],
  providers: [ClientService],
})
export class ClientModule {}
