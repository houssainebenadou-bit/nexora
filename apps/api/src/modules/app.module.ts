import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { AiController } from './ai/ai.controller';
import { AlertsService } from './alerts/alerts.service';
import { AuditController } from './audit/audit.controller';
import { AuditService } from './audit/audit.service';
import { BackupController } from './backup/backup.controller';
import { BackupService } from './backup/backup.service';
import { InvoicesController } from './invoices/invoices.controller';
import { InvoicesService } from './invoices/invoices.service';
import { NotificationsController } from './alerts/notifications.controller';
import { PurchasesController } from './purchases/purchases.controller';
import { PurchasesService } from './purchases/purchases.service';
import { ReportsController } from './reports/reports.controller';
import { CustomerReturnsController } from './returns/returns.controller';
import { CustomerReturnsService } from './returns/returns.service';
import { ReportsService } from './reports/reports.service';
import { StockController } from './stock/stock.controller';
import { StockService } from './stock/stock.service';
import { SuppliersController } from './suppliers/suppliers.controller';
import { SuppliersService } from './suppliers/suppliers.service';
import { WarehousesController } from './warehouses/warehouses.controller';
import { WarehousesService } from './warehouses/warehouses.service';
import { AiService } from './ai/ai.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { AuthRateLimiter } from './auth/auth-rate-limit';
import { CategoriesController } from './categories/categories.controller';
import { CategoriesService } from './categories/categories.service';
import { CustomersController } from './customers/customers.controller';
import { CustomersService } from './customers/customers.service';
import { DashboardController } from './dashboard/dashboard.controller';
import {
  DeliveryNotesController,
  OrderDeliveryNoteController,
} from './delivery-notes/delivery-notes.controller';
import { DeliveryNotesService } from './delivery-notes/delivery-notes.service';
import { ExpensesController, TreasuryController } from './expenses/expenses.controller';
import { ExpensesService } from './expenses/expenses.service';
import { DashboardService } from './dashboard/dashboard.service';
import { HealthController } from './health/health.controller';
import {
  MembersController,
  OrganizationController,
  OrganizationSettingsController,
} from './members/members.controller';
import { MembersService, OrganizationService } from './members/members.service';
import { OrdersController } from './orders/orders.controller';
import { OrdersService } from './orders/orders.service';
import { ProductsController } from './products/products.controller';
import { ProductsService } from './products/products.service';
import { MailerService } from './common/mailer';
import { AccountController } from './account/account.controller';
import { AccountService } from './account/account.service';
import { HrController } from './hr/hr.controller';
import { HrService } from './hr/hr.service';
import { PromosController } from './promos/promos.controller';
import { PromosService } from './promos/promos.service';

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
