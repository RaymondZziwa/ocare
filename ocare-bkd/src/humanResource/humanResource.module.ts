import { Module } from '@nestjs/common';
import { EmployeeController } from './employees/employee.controller';
import { EmployeeService } from './employees/employee.service';

@Module({
  controllers: [EmployeeController],
  providers: [EmployeeService],
})
export class HumanResourceModule {}
