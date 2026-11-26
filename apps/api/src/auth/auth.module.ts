import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt.guard';
import { SupplierAccountService } from './supplier-account.service';
import { jwtSecret } from './jwt-secret';

@Module({
  imports: [
    // registerAsync: the factory runs when the app starts, after the
    // environment is loaded, and jwtSecret() stops a production start that
    // has no proper key (audit A2). register() read process.env at import
    // time and fell back to a key that is in this repository.
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: jwtSecret(),
        signOptions: { expiresIn: process.env.API_JWT_TTL || '12h' },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtAuthGuard, SupplierAccountService],
  exports: [AuthService, JwtAuthGuard, JwtModule, SupplierAccountService],
})
export class AuthModule {}
