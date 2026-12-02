// Shared look for the Updates page: the console's slate cards with the blue accent.
export const card = "rounded-xl border border-slate-200 bg-white shadow-sm min-w-0";
export const cardBody = "p-5 space-y-4";
export const primary = "inline-flex items-center justify-center rounded-lg bg-[#4DA2FF] px-4 py-2 text-sm font-medium text-white hover:bg-[#2e8ed4] disabled:cursor-not-allowed disabled:opacity-50";
export const secondary = "inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";
export const danger = "inline-flex items-center justify-center rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50";
export const field = "mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#4DA2FF] disabled:bg-slate-50";
export const badge = "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium";
export const tone = {
  green: "bg-green-100 text-green-800",
  red: "bg-red-100 text-red-800",
  amber: "bg-amber-100 text-amber-800",
  blue: "bg-blue-100 text-blue-800",
  slate: "bg-slate-100 text-slate-700",
} as const;
