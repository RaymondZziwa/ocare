import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { AppOrdersService } from './orders.service';
import { AppOrdersController } from './orders.controller';
import { ConfigModule } from '@nestjs/config';

@Module({
  imports: [HttpModule, ConfigModule],
  controllers: [AppOrdersController],
  providers: [AppOrdersService],
})
export class AppOrdersModule {}
