/** Reports/audit/backup/settings, AI copilot, promo codes and HR. Spread into `api` by ./index. */
import { request, requestBlob } from "./client";
import { normPromo, normMarginRow, normOrgSettings, normAiAnswer, Raw } from "./normalize";
import { num } from "../format";
import type { Locale } from "../i18n";
import type {
  PromoCode,
  PromoCodeInput,
  AiLanguage,
  AiAnswer,
  AiStatus,
  MarginReport,
  AuditEntry,
  OrgSettings,
  BackupImportResult,
} from "./types";

export const adminEndpoints = {
  /* reports, audit, backup, org settings */
  async marginReport(days: 7 | 30 | 90): Promise<MarginReport> {
    const r = await request<Raw>(`/reports/margin?days=${days}`);
    const totals = (r.totals ?? {}) as Raw;
    return {
      period: String(r.period ?? days),
      totals: {
        revenue: num(totals.revenue as string | number),
        cost: num(totals.cost as string | number),
        margin: num(totals.margin as string | number),
        marginPct: num(totals.marginPct as string | number),
        orders: num(totals.orders as string | number),
      },
      byCustomer: (Array.isArray(r.byCustomer) ? (r.byCustomer as Raw[]) : []).map(
        normMarginRow,
      ),
      byCategory: (Array.isArray(r.byCategory) ? (r.byCategory as Raw[]) : []).map(
        normMarginRow,
      ),
      byDay: (Array.isArray(r.byDay) ? (r.byDay as Raw[]) : []).map((day) => ({
        date: String(day.date ?? ""),
        revenue: num(day.revenue as string | number),
        cost: num(day.cost as string | number),
        margin: num(day.margin as string | number),
      })),
    };
  },
  async auditLog(params: {
    action?: string;
    entity?: string;
    actorId?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: AuditEntry[]; total: number; page: number; pageSize: number }> {
    const qs = new URLSearchParams();
    if (params.action) qs.set("action", params.action);
    if (params.entity) qs.set("entity", params.entity);
    if (params.actorId) qs.set("actorId", params.actorId);
    qs.set("page", String(params.page ?? 1));
    qs.set("pageSize", String(params.pageSize ?? 20));
    const res = await request<Raw>(`/audit?${qs.toString()}`);
    const items = (Array.isArray(res?.items) ? (res.items as Raw[]) : []).map((a) => ({
      id: String(a.id),
      actorId: (a.actorId as string | null) ?? null,
      actorName: String(a.actorName ?? ""),
      action: String(a.action ?? ""),
      entity: String(a.entity ?? ""),
      entityId: (a.entityId as string | null) ?? null,
      metadata: a.metadata ?? null,
      createdAt: String(a.createdAt ?? ""),
    }));
    return {
      items,
      total: num(res?.total as string | number) || items.length,
      page: num(res?.page as string | number) || (params.page ?? 1),
      pageSize: num(res?.pageSize as string | number) || (params.pageSize ?? 20),
    };
  },
  backupExport(includeAudit: boolean): Promise<Blob> {
    return requestBlob(`/backup/export?includeAudit=${includeAudit ? "true" : "false"}`);
  },
  async backupImport(backup: unknown): Promise<BackupImportResult> {
    const res = await request<Raw>("/backup/import", { method: "POST", body: { backup } });
    const countsRaw =
      res?.counts && typeof res.counts === "object" ? (res.counts as Raw) : {};
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(countsRaw)) counts[k] = num(v as string | number);
    return { organizationId: String(res?.organizationId ?? ""), counts };
  },
  async orgSettings(): Promise<OrgSettings> {
    return normOrgSettings(await request<Raw>("/organizations/current/settings"));
  },
  async updateOrgSettings(input: Partial<OrgSettings>): Promise<OrgSettings> {
    return normOrgSettings(
      await request<Raw>("/organizations/current/settings", { method: "PATCH", body: input }),
    );
  },

  /* AI copilot */
  async aiStatus(): Promise<AiStatus> {
    const raw = await request<Raw>("/ai/status");
    return {
      mode: raw.mode === "gemini" ? "gemini" : "not_configured",
      model: typeof raw.model === "string" && raw.model ? raw.model : undefined,
      tools: Array.isArray(raw.tools)
        ? raw.tools.filter((t): t is string => typeof t === "string")
        : [],
      languages: Array.isArray(raw.languages)
        ? raw.languages.filter(
            (l): l is AiLanguage => l === "fr" || l === "en" || l === "darija",
          )
        : [],
    };
  },
  async aiAsk(question: string, locale: Locale): Promise<AiAnswer> {
    return normAiAnswer(
      await request<Raw>("/ai/ask", { method: "POST", body: { question, locale } }),
    );
  },

  /* promo codes */
  async promos(): Promise<PromoCode[]> {
    const rows = await request<Raw[]>("/promo-codes");
    return (Array.isArray(rows) ? rows : []).map(normPromo);
  },
  async createPromo(input: PromoCodeInput): Promise<PromoCode> {
    return normPromo(await request<Raw>("/promo-codes", { method: "POST", body: input }));
  },
  async updatePromo(id: string, input: Partial<PromoCodeInput>): Promise<PromoCode> {
    return normPromo(
      await request<Raw>(`/promo-codes/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      }),
    );
  },
  deletePromo(id: string): Promise<void> {
    return request<void>(`/promo-codes/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  /* HR & payroll (money fields stay 2-decimal strings, API convention) */
  employees(includeArchived?: boolean): Promise<Raw[]> {
    return request<Raw[]>(`/hr/employees${includeArchived ? "?includeArchived=true" : ""}`);
  },
  createEmployee(input: Raw): Promise<Raw> {
    return request<Raw>("/hr/employees", { method: "POST", body: input });
  },
  updateEmployee(id: string, input: Raw): Promise<Raw> {
    return request<Raw>(`/hr/employees/${encodeURIComponent(id)}`, { method: "PATCH", body: input });
  },
  archiveEmployee(id: string): Promise<Raw> {
    return request<Raw>(`/hr/employees/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  restoreEmployee(id: string): Promise<Raw> {
    return request<Raw>(`/hr/employees/${encodeURIComponent(id)}/restore`, { method: "POST" });
  },
  attendance(year: number, month: number): Promise<Raw[]> {
    return request<Raw[]>(`/hr/attendance?year=${year}&month=${month}`);
  },
  upsertAttendance(input: Raw): Promise<Raw> {
    return request<Raw>("/hr/attendance", { method: "PUT", body: input });
  },
  leaveRequests(): Promise<Raw[]> {
    return request<Raw[]>("/hr/leave-requests");
  },
  createLeaveRequest(input: Raw): Promise<Raw> {
    return request<Raw>("/hr/leave-requests", { method: "POST", body: input });
  },
  approveLeaveRequest(id: string): Promise<Raw> {
    return request<Raw>(`/hr/leave-requests/${encodeURIComponent(id)}/approve`, { method: "POST" });
  },
  rejectLeaveRequest(id: string): Promise<Raw> {
    return request<Raw>(`/hr/leave-requests/${encodeURIComponent(id)}/reject`, { method: "POST" });
  },
  payrollRuns(): Promise<Raw[]> {
    return request<Raw[]>("/hr/payroll-runs");
  },
  createPayrollRun(input: { periodYear: number; periodMonth: number }): Promise<Raw> {
    return request<Raw>("/hr/payroll-runs", { method: "POST", body: input });
  },
  payrollRun(id: string): Promise<Raw> {
    return request<Raw>(`/hr/payroll-runs/${encodeURIComponent(id)}`);
  },
  finalizePayrollRun(id: string): Promise<Raw> {
    return request<Raw>(`/hr/payroll-runs/${encodeURIComponent(id)}/finalize`, { method: "POST" });
  },
  payslipPdf(id: string, locale: Locale): Promise<Blob> {
    return requestBlob(`/hr/payslips/${encodeURIComponent(id)}/pdf?locale=${locale}`);
  },
  employeeDocuments(employeeId: string): Promise<Raw[]> {
    return request<Raw[]>(`/hr/employees/${encodeURIComponent(employeeId)}/documents`);
  },
  uploadEmployeeDocument(
    employeeId: string,
    input: { name: string; mimeType: string; dataBase64: string },
  ): Promise<Raw> {
    return request<Raw>(`/hr/employees/${encodeURIComponent(employeeId)}/documents`, {
      method: "POST",
      body: input,
    });
  },
  downloadEmployeeDocument(id: string): Promise<Blob> {
    return requestBlob(`/hr/documents/${encodeURIComponent(id)}/download`);
  },
  deleteEmployeeDocument(id: string): Promise<unknown> {
    return request<unknown>(`/hr/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
};
