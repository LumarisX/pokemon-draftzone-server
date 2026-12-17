import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { Roles } from "@modules/auth/roles.decorator";
import { RolesGuard } from "@modules/auth/roles.guard";
import { UserRole } from "@modules/user/user.schema";
import { User } from "@core/decorators/user.decorator";
import { ChatReportService } from "@modules/chat/chat-report.service";
import { ResolveChatReportDto } from "@modules/chat/chat.dto";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { AdminAccountService } from "./admin-account.service";
import { AdminLeagueService } from "./admin-league.service";
import {
  AccountNoteDto,
  AccountSearchDto,
  ResetDisplayNameDto,
  SetAccountRolesDto,
  TransferAccountDto,
} from "./admin.dto";
import { AdminService } from "./admin.service";
import { BUCKET_UNITS, BucketUnit } from "./domain/time-buckets";

function parseBucket(bucket: string): BucketUnit {
  if (!BUCKET_UNITS.includes(bucket as BucketUnit)) {
    throw new BadRequestException(
      `bucket must be one of: ${BUCKET_UNITS.join(", ")}`,
    );
  }
  return bucket as BucketUnit;
}

@Controller("admin")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.OWNER)
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly chatReports: ChatReportService,
    private readonly accounts: AdminAccountService,
    private readonly leagues: AdminLeagueService,
  ) {}

  @Post("users/reset-display-name")
  resetDisplayName(@User() sub: string, @Body() body: ResetDisplayNameDto) {
    return this.adminService.resetDisplayName(sub, body);
  }

  @Post("accounts/lock")
  lockAccount(@User() sub: string, @Body() body: AccountNoteDto) {
    return this.accounts.lock(sub, body);
  }

  @Post("accounts/unlock")
  unlockAccount(@User() sub: string, @Body() body: AccountNoteDto) {
    return this.accounts.unlock(sub, body);
  }

  @Post("accounts/roles")
  setAccountRoles(@User() sub: string, @Body() body: SetAccountRolesDto) {
    return this.accounts.setRoles(sub, body);
  }

  @Post("accounts/transfer")
  transferAccount(@User() sub: string, @Body() body: TransferAccountDto) {
    return this.accounts.transfer(sub, body);
  }

  @Post("accounts/transfer/undo")
  undoAccountTransfer(@User() sub: string, @Body() body: AccountNoteDto) {
    return this.accounts.undoTransfer(sub, body);
  }

  @Post("accounts/merge/undo")
  undoAccountMerge(@User() sub: string, @Body() body: AccountNoteDto) {
    return this.accounts.undoMerge(sub, body);
  }

  @Get("accounts/search")
  searchAccounts(@Query() query: AccountSearchDto) {
    return this.accounts.search(query.q);
  }

  @Get("accounts/:profileId")
  describeAccount(@Param("profileId") profileId: string) {
    return this.accounts.describe(profileId);
  }

  @Get("chat-reports")
  getChatReports() {
    return this.chatReports.listEscalated();
  }

  @Post("chat-reports/:reportId/resolve")
  resolveChatReport(
    @User() sub: string,
    @Param("reportId") reportId: string,
    @Body() body: ResolveChatReportDto,
  ) {
    return this.chatReports.resolveEscalated(reportId, sub, body.action);
  }

  @Get("users/summary")
  getSummary() {
    return this.adminService.getSummary();
  }

  @Get("users/login-providers")
  getLoginProviders() {
    return this.adminService.getLoginProviders();
  }

  @Get("users/engagement")
  getEngagement() {
    return this.adminService.getEngagement();
  }

  @Get("users/account-age")
  getAccountAge() {
    return this.adminService.getAccountAge();
  }

  @Get("users/settings-distribution")
  getSettingsDistribution() {
    return this.adminService.getSettingsDistributions();
  }

  @Get("users/time-series")
  getTimeSeries(@Query("bucket") bucket = "day") {
    return this.adminService.getTimeSeries(parseBucket(bucket));
  }

  @Get("leagues")
  getLeagueOverview(@User() sub: string) {
    return this.leagues.overview(sub);
  }

  @Get("leagues/time-series")
  getLeagueTimeSeries(@Query("bucket") bucket = "week") {
    return this.leagues.timeSeries(parseBucket(bucket));
  }
}
