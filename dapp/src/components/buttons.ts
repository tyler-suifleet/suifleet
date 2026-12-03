/* Shared button looks. The base stylesheet boxes every <button>; these utilities
   replace that look completely (utilities win over the base layer). */
const BTN = "inline-flex min-h-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";
/** The one main action in a view. */
export const BTN_PRIMARY = `${BTN} border border-transparent bg-[#1f6fd1] px-3.5 py-2 text-white shadow-sm hover:bg-[#185bb0]`;
/** Ordinary actions. */
export const BTN_SECONDARY = `${BTN} border border-slate-300 bg-white px-3.5 py-2 text-slate-700 shadow-sm hover:border-slate-400 hover:bg-slate-50`;
/** Compact action inside a table row. */
export const BTN_ROW = `${BTN} border border-transparent bg-blue-50 px-3 py-1.5 text-[#185bb0] hover:bg-blue-100`;
/** Text-only control, such as a sortable column header or an icon. */
export const BTN_PLAIN = `${BTN} border-0 bg-transparent p-0 shadow-none hover:bg-transparent`;
