"use client";

import { useEffect, useId, useState } from "react";
import {
  Activity,
  Clock,
  Cpu,
  ExternalLink,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  computeNextAiQuotaReset,
  type AiUsageStats,
} from "@/lib/ai-usage";

interface AiUsageSidebarProps {
  open: boolean;
  onClose: () => void;
  stats: AiUsageStats;
  onUpdateDailyLimit: (newLimit: number) => void;
  onResetLocalCounters: () => void;
}

export function AiUsageSidebar({
  open,
  onClose,
  stats,
  onUpdateDailyLimit,
  onResetLocalCounters,
}: AiUsageSidebarProps) {
  const [limitDraft, setLimitDraft] = useState(String(stats.dailyQuotaLimit));
  const [tickMs, setTickMs] = useState<number | null>(null);
  const limitInputId = useId();
  const headingId = useId();

  useEffect(() => {
    if (!open) return;
    Promise.resolve().then(() => setTickMs(Date.now()));
    const interval = setInterval(() => {
      setTickMs(Date.now());
    }, 15_000);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearInterval(interval);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const limit = Math.max(1, stats.dailyQuotaLimit);
  const used = stats.usedTodayRequests;
  const remaining = Math.max(0, limit - used);
  const pct = Math.min(100, Math.round((used / limit) * 100));
  const resetInfo = tickMs ? computeNextAiQuotaReset(new Date(tickMs)) : null;

  const handleSaveLimit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(limitDraft.replace(/\D/g, ""));
    if (Number.isFinite(num) && num >= 1 && num <= 100_000) {
      onUpdateDailyLimit(num);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-[#111114]/45 backdrop-blur-xs"
      />

      {/* Clean Right Slide-Over Drawer with Dark Indigo #242140 Summary Card */}
      <aside
        role="region"
        aria-labelledby={headingId}
        className="relative z-10 flex h-dvh w-full max-w-md flex-col border-l border-[#E4E5F0] bg-[#F6F6F9] shadow-[-16px_0_40px_rgba(36,33,64,0.16)]"
      >
        <header className="flex items-center justify-between gap-3 border-b border-[#E4E5F0] bg-white px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#C7C8F2] bg-[#E8E8FA] text-[#242140]">
              <Activity className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id={headingId}
                className="text-base font-bold tracking-tight text-[#121217]"
              >
                Sidebar Usage AI &amp; Kuota
              </h2>
              <p className="text-[11px] font-medium text-[#5E5E6E]">
                Pemantauan request, token &amp; jadwal reset harian
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup Sidebar Usage AI"
            className="nb-btn-sm inline-flex min-h-9 min-w-9 items-center justify-center bg-[#F6F6F9] text-[#242140] hover:bg-[#E8E8FA]"
          >
            <X className="h-4.5 w-4.5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 [overscroll-behavior:contain]">
          {/* Card 1: Dark Indigo (#242140) BloomFi Summary Card */}
          <div className="space-y-3 rounded-[24px] border border-[#322E59] bg-[#242140] p-4 text-white shadow-[0_12px_32px_-8px_rgba(36,33,64,0.32)]">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[10px] font-bold tracking-wide text-[#C7C8F2] uppercase">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                KUOTA AI HARIAN
              </span>
              <span className="tabular-nums rounded-full bg-white/15 px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                {pct}% Terpakai
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-[14px] border border-white/10 bg-white/8 p-2.5">
                <span className="block text-[10px] font-bold tracking-wider text-[#C7C8F2] uppercase">
                  TOTAL KUOTA
                </span>
                <span className="tabular-nums mt-0.5 block font-mono text-xl font-extrabold text-white">
                  {limit}
                </span>
              </div>
              <div className="rounded-[14px] border border-[#C7C8F2]/30 bg-[#E8E8FA] p-2.5 text-[#242140]">
                <span className="block text-[10px] font-bold tracking-wider uppercase">
                  DIGUNAKAN
                </span>
                <span className="tabular-nums mt-0.5 block font-mono text-xl font-extrabold">
                  {used}
                </span>
              </div>
              <div className="rounded-[14px] border border-[#BBF7D0] bg-[#DCFCE7] p-2.5 text-[#166534]">
                <span className="block text-[10px] font-bold tracking-wider uppercase">
                  SISA KUOTA
                </span>
                <span className="tabular-nums mt-0.5 block font-mono text-xl font-extrabold">
                  {remaining}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/15">
                <div
                  style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                  className="h-full rounded-full bg-[#C7C8F2] transition-all"
                />
              </div>
              <div className="tabular-nums flex items-center justify-between text-[11px] font-medium text-[#E8E8FA]/85">
                <span>Sukses Gemini: {stats.successToday}</span>
                <span>Gagal/Limit: {stats.failedToday}</span>
                <span>Total: {stats.totalRequestsAllTime}</span>
              </div>
            </div>

            {/* Target Limit Customizer */}
            <form
              onSubmit={handleSaveLimit}
              className="flex items-end gap-2 rounded-[16px] border border-white/15 bg-white/10 p-2.5"
            >
              <div className="flex-1">
                <label
                  htmlFor={limitInputId}
                  className="block text-[10px] font-bold tracking-wide text-[#E8E8FA] uppercase"
                >
                  Atur Batas Kuota Harian (sesuai tier Google AI)
                </label>
                <input
                  id={limitInputId}
                  type="text"
                  inputMode="numeric"
                  value={limitDraft}
                  onChange={(e) => setLimitDraft(e.target.value.replace(/\D/g, ""))}
                  className="tabular-nums mt-1 w-full rounded-[10px] border border-white/25 bg-white px-2.5 py-1 font-mono text-xs font-bold text-[#121217]"
                />
              </div>
              <button
                type="submit"
                className="inline-flex min-h-9 items-center justify-center rounded-full bg-[#C7C8F2] px-4 py-1.5 text-xs font-bold text-[#242140] transition-colors hover:bg-[#E8E8FA]"
              >
                Simpan
              </button>
            </form>
          </div>

          {/* Card 2: Jadwal Reset Harian */}
          <div className="nb-card space-y-2.5 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="nb-pill">
                <Clock className="h-3 w-3 text-[#242140]" aria-hidden="true" />
                WAKTU RESET KUOTA
              </span>
              <span className="tabular-nums rounded-full border border-[#E4E5F0] bg-[#F6F6F9] px-2.5 py-0.5 font-mono text-xs font-bold text-[#242140]">
                {resetInfo ? resetInfo.wibTimeLabel : "15:00 WIB"}
              </span>
            </div>

            <div className="rounded-[16px] border border-[#E4E5F0] bg-[#F6F6F9] p-3">
              <p className="nb-micro text-[10px] text-[#5E5E6E]">
                RESET BERIKUTNYA DALAM
              </p>
              <p className="tabular-nums mt-0.5 font-mono text-2xl font-extrabold text-[#242140]">
                {resetInfo ? resetInfo.countdownLabel : "Menghitung…"}
              </p>
              <p className="mt-1 text-xs font-medium text-[#5E5E6E]">
                Kuota harian Google AI Studio direset setiap pukul{" "}
                <strong className="text-[#121217]">00:00 Waktu Pasifik (PT)</strong> (sekitar{" "}
                <strong className="text-[#121217]">{resetInfo ? resetInfo.wibTimeLabel : "15:00 WIB"}</strong>). Siklus aktif:{" "}
                <code className="font-mono font-bold text-[#121217]">
                  {resetInfo ? resetInfo.ptDateLabel : stats.dayKeyPt || "—"}
                </code>
                .
              </p>
            </div>
          </div>

          {/* Card 3: Token & OCR Lokal Cadangan */}
          <div className="nb-card space-y-2.5 bg-white p-4">
            <span className="nb-pill">
              <Cpu className="h-3 w-3 text-[#242140]" aria-hidden="true" />
              RINCIAN TOKEN &amp; OCR LOKAL
            </span>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-[14px] border border-[#E4E5F0] bg-[#F6F6F9] p-2.5">
                <span className="nb-micro block text-[10px] text-[#5E5E6E]">
                  TOKEN HARI INI
                </span>
                <span className="tabular-nums mt-0.5 block font-mono text-base font-extrabold text-[#121217]">
                  {stats.totalTokensToday.toLocaleString("id-ID")}
                </span>
                <span className="tabular-nums text-[11px] font-medium text-[#5E5E6E]">
                  In: {stats.promptTokensToday.toLocaleString("id-ID")} · Out:{" "}
                  {stats.outputTokensToday.toLocaleString("id-ID")}
                </span>
              </div>

              <div className="rounded-[14px] border border-[#E4E5F0] bg-[#F6F6F9] p-2.5">
                <span className="nb-micro block text-[10px] text-[#5E5E6E]">
                  OCR LOKAL (GRATIS)
                </span>
                <span className="tabular-nums mt-0.5 block font-mono text-base font-extrabold text-[#121217]">
                  {stats.localOcrToday} kali
                </span>
                <span className="text-[11px] font-medium text-[#5E5E6E]">
                  Tanpa kuota API
                </span>
              </div>
            </div>

            <div className="rounded-[14px] border border-[#E4E5F0] bg-[#F6F6F9] px-3 py-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#5E5E6E]">Model Terakhir:</span>
                <span className="font-mono font-bold text-[#121217]">
                  {stats.lastModelUsed || "Belum ada"}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between">
                <span className="font-medium text-[#5E5E6E]">Total Token Akumulasi:</span>
                <span className="tabular-nums font-mono font-bold text-[#121217]">
                  {stats.totalTokensAllTime.toLocaleString("id-ID")}
                </span>
              </div>
            </div>
          </div>

          {/* Card 4: Log Terakhir & Dashboard Resmi */}
          <div className="nb-card space-y-3 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="nb-pill">AKTIVITAS TERBARU</span>
              <a
                href="https://aistudio.google.com/usage"
                target="_blank"
                rel="noopener noreferrer"
                className="nb-btn-sm inline-flex min-h-8 items-center gap-1 bg-white px-3 py-1 text-[11px] text-[#242140] hover:bg-[#E8E8FA]"
              >
                Cek Kuota Resmi AI Studio
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>

            {stats.recentLogs.length === 0 ? (
              <p className="rounded-[14px] border border-dashed border-[#C7C8F2] p-3 text-center text-xs font-medium text-[#5E5E6E]">
                Belum ada riwayat pemakaian AI/OCR di sesi browser ini.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {stats.recentLogs.slice(0, 6).map((log) => (
                  <li
                    key={log.id}
                    className="flex items-center justify-between gap-2 rounded-[14px] border border-[#E4E5F0] bg-[#F6F6F9] px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono text-[11px] font-bold text-[#121217]">
                        {log.engine === "gemini" ? "Gemini" : "OCR Lokal"} ·{" "}
                        {log.model}
                      </p>
                      <p className="tabular-nums text-[10px] font-medium text-[#5E5E6E]">
                        {new Date(log.timestamp).toLocaleTimeString("id-ID")} ·{" "}
                        {log.totalTokens > 0
                          ? `${log.totalTokens} token`
                          : "Gratis"}
                      </p>
                    </div>
                    <span
                      className={`tabular-nums shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${
                        log.ok
                          ? "border-[#BBF7D0] bg-[#DCFCE7] text-[#166534]"
                          : "border-[#FECACA] bg-[#FEE2E2] text-[#991B1B]"
                      }`}
                    >
                      {log.ok ? `${log.status} OK` : `${log.status}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <button
              type="button"
              onClick={onResetLocalCounters}
              className="nb-btn-sm inline-flex min-h-9 w-full items-center justify-center gap-1.5 bg-[#F6F6F9] px-3 py-1.5 text-xs text-[#5E5E6E] hover:bg-[#E8E8FA] hover:text-[#242140]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset Catatan Pemakaian Lokal
            </button>

            <p className="text-[11px] font-medium text-[#4B5563]">
              Catatan: Google AI Studio tidak menyediakan endpoint API publik untuk
              sisa kuota cloud secara langsung, sehingga hitungan di atas dilacak
              akurat per request di aplikasi dan disinkronkan dengan jadwal reset
              00:00 Pacific Time Google.
            </p>
          </div>
        </div>
      </aside>
    </div>
  );
}
