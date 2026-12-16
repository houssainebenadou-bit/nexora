import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { AiController } from './ai.controller';
import { AlertsService } from './alerts.service';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { BackupController } from './backup.controller';
import { BackupService } from './backup.service';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';
import { NotificationsController } from './notifications.controller';
import { PurchasesController } from './purchases.controller';
import { PurchasesService } from './purchases.service';
import { ReportsController } from './reports.controller';
import { CustomerReturnsController } from './returns.controller';
import { CustomerReturnsService } from './returns.service';
import { ReportsService } from './reports.service';
import { StockController } from './stock.controller';
import { StockService } from './stock.service';
import { SuppliersController } from './suppliers.controller';
import { SuppliersService } from './suppliers.service';
import { WarehousesController } from './warehouses.controller';
import { WarehousesService } from './warehouses.service';
import { AiService } from './ai.service';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { AuthRateLimiter } from './auth-rate-limit';
import { CategoriesController } from './categories.controller';
import { CategoriesService } from './categories.service';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { DashboardController } from './dashboard.controller';
import {
  DeliveryNotesController,
  OrderDeliveryNoteController,
} from './delivery-notes.controller';
import { DeliveryNotesService } from './delivery-notes.service';
import { ExpensesController, TreasuryController } from './expenses.controller';
import { ExpensesService } from './expenses.service';
import { DashboardService } from './dashboard.service';
import { HealthController } from './health.controller';
import {
  MembersController,
  OrganizationController,
  OrganizationSettingsController,
} from './members.controller';
import { MembersService, OrganizationService } from './members.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { MailerService } from './mailer';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';
import { HrController } from './hr.controller';
import { HrService } from './hr.service';
import { PromosController } from './promos.controller';
import { PromosService } from './promos.service';

@Module({
  controllers: [
    HealthController,
    AuthController,
    ProductsController,
    CategoriesController,
    CustomersController,
    OrdersController,
    DashboardController,
    MembersController,
    OrganizationController,
    OrganizationSettingsController,
    AiController,
    WarehousesController,
    StockController,
    SuppliersController,
    PurchasesController,
    InvoicesController,
    NotificationsController,
    ReportsController,
    AuditController,
    BackupController,
    OrderDeliveryNoteController,
    DeliveryNotesController,
    ExpensesController,
    TreasuryController,
    CustomerReturnsController,
    AccountController,
    HrController,
    PromosController,
  ],
  providers: [
    PrismaService,
    AuthService,
    AuthRateLimiter,
    ProductsService,
    CategoriesService,
    CustomersService,
    OrdersService,
    DashboardService,
    MembersService,
    OrganizationService,
    AiService,
    AuditService,
    AlertsService,
    WarehousesService,
    StockService,
    SuppliersService,
    PurchasesService,
    InvoicesService,
    ReportsService,
    BackupService,
    DeliveryNotesService,
    ExpensesService,
    CustomerReturnsService,
    MailerService,
    AccountService,
    HrService,
    PromosService,
    // Authenticated + permission-checked by default; only @Public()
    // routes (health, register/login/refresh/logout) skip the guard.
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
