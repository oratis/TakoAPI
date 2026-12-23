"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useAsync, fetchJson } from "@/hooks/useAsync";
import { ScrollText, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";

interface LogItem {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: string | null;
  createdAt: string;
  admin: {
    name: string | null;
    email: string;
  };
}

interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

const ACTION_BADGE_STYLES: Record<string, string> = {
  create: "bg-green-50 text-green-700",
  update: "bg-blue-50 text-blue-700",
  delete: "bg-red-50 text-red-700",
  approve: "bg-green-50 text-green-700",
  reject: "bg-red-50 text-red-700",
  role_change: "bg-purple-50 text-purple-700",
  credit_adjust: "bg-amber-50 text-amber-700",
  topup_refund: "bg-amber-50 text-amber-700",
};

const ACTION_LABEL_KEY: Record<string, string> = {
  create: "actionCreate",
  update: "actionUpdate",
  delete: "actionDelete",
  approve: "actionApproveLog",
  reject: "actionRejectLog",
  role_change: "actionRoleChange",
  credit_adjust: "actionCreditAdjust",
  topup_refund: "actionTopupRefund",
};

const TARGET_TYPE_LABEL_KEY: Record<string, string> = {
  skill: "targetSkill",
  agent: "targetAgent",
  category: "targetCategory",
  user: "targetUser",
  payment: "targetPayment",
};

function getActionBadgeStyle(action: string): string {
  return ACTION_BADGE_STYLES[action] || "bg-gray-100 text-gray-700";
}

export default function AdminLogsPage() {
  const t = useTranslations("Admin");
  const [page, setPage] = useState(1);

  const { data, loading, error, reload } = useAsync(
    () => fetchJson<{ logs: LogItem[]; pagination: Pagination }>(
      `/api/admin/logs?${new URLSearchParams({ page: String(page), limit: "30" })}`
    ),
    [page]
  );

  const logs = data?.logs ?? [];
  const pagination = data?.pagination ?? { page, limit: 30, total: 0, totalPages: 0 };

  const actionLabel = (action: string) => {
    const key = ACTION_LABEL_KEY[action];
    return key ? t(key) : action.replace("_", " ");
  };

  const targetTypeLabel = (targetType: string) => {
    const key = TARGET_TYPE_LABEL_KEY[targetType];
    return key ? t(key) : targetType;
  };

  const formatTimestamp = (dateStr: string) => {
    const d = new Date(dateStr);
    return (
      d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) +
      " " +
      d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })
    );
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <ScrollText className="h-6 w-6 text-purple-600" />
          {t("logsTitle")}
        </h1>
        <span className="text-sm text-gray-600">
          {t("logsTotal", { count: pagination.total })}
        </span>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200">
                <th className="text-start px-4 py-3 font-medium text-gray-600">{t("colTimestamp")}</th>
                <th className="text-start px-4 py-3 font-medium text-gray-600">{t("colAdmin")}</th>
                <th className="text-start px-4 py-3 font-medium text-gray-600">{t("colAction")}</th>
                <th className="text-start px-4 py-3 font-medium text-gray-600">{t("colTargetType")}</th>
                <th className="text-start px-4 py-3 font-medium text-gray-600">{t("colTargetId")}</th>
                <th className="text-start px-4 py-3 font-medium text-gray-600">{t("colDetail")}</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center">
                    <div className="flex items-center justify-center gap-2 text-gray-600">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      {t("loadingLogs")}
                    </div>
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center">
                    <p className="text-sm text-gray-600 mb-3">{t("somethingWentWrong")}</p>
                    <button
                      onClick={reload}
                      className="px-4 py-2 rounded-lg text-sm font-medium bg-purple-600 text-white hover:bg-purple-700"
                    >
                      {t("retry")}
                    </button>
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center text-gray-600">
                    {t("noLogsFound")}
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id} className="border-b border-gray-100 hover:bg-gray-50/50 transition-colors">
                    <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                      {formatTimestamp(log.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium text-gray-900">
                        {log.admin.name || log.admin.email}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block text-xs px-2 py-0.5 rounded-full font-medium ${getActionBadgeStyle(
                          log.action
                        )}`}
                      >
                        {actionLabel(log.action)}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-xs bg-gray-100 text-gray-700 px-2 py-0.5 rounded capitalize">
                        {targetTypeLabel(log.targetType)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-gray-600 font-mono text-xs">
                      {log.targetId.length > 12
                        ? log.targetId.slice(0, 12) + "..."
                        : log.targetId}
                    </td>
                    <td className="px-4 py-3 text-gray-600 max-w-xs truncate">
                      {log.detail || t("emptyDetail")}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-gray-200 bg-gray-50">
            <p className="text-xs text-gray-600">
              {t("showingRange", {
                from: (pagination.page - 1) * pagination.limit + 1,
                to: Math.min(pagination.page * pagination.limit, pagination.total),
                total: pagination.total,
              })}
            </p>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={pagination.page <= 1}
                aria-label={t("prevPage")}
                className="p-1.5 rounded-lg text-gray-600 hover:bg-gray-200 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              {Array.from({ length: pagination.totalPages }, (_, i) => i + 1)
                .filter((p) => {
                  const current = pagination.page;
                  return p === 1 || p === pagination.totalPages || Math.abs(p - current) <= 1;
                })
                .reduce<(number | string)[]>((acc, p, idx, arr) => {
                  if (idx > 0 && p - (arr[idx - 1] as number) > 1) acc.push("...");
                  acc.push(p);
                  return acc;
                }, [])
                .map((item, idx) =>
                  typeof item === "string" ? (
                    <span key={`ellipsis-${idx}`} className="px-1 text-gray-600 text-xs">
                      ...
                    </span>
                  ) : (
                    <button
                      key={item}
                      onClick={() => setPage(item)}
                      aria-current={item === pagination.page ? "page" : undefined}
                      className={`min-w-[28px] h-7 rounded-lg text-xs font-medium transition-colors ${
                        item === pagination.page
                          ? "bg-purple-600 text-white"
                          : "hover:bg-gray-200 text-gray-600"
                      }`}
                    >
                      {item}
                    </button>
                  )
                )}
              <button
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                disabled={pagination.page >= pagination.totalPages}
                aria-label={t("nextPage")}
                className="p-1.5 rounded-lg text-gray-600 hover:bg-gray-200 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
