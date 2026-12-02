"use client";

import { useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

/**
 * A page that moved into another one. Static export has no server redirects, so this
 * replaces the old address in the browser, keeping its query and hash, and offers a link.
 */
export function MovedPage({ title, to, label, params, hash = "" }: {
  title: string; to: string; label: string; params?: Record<string, string>; hash?: string;
}) {
  const router = useRouter();
  const extra = useMemo(() => new URLSearchParams(params ?? {}).toString(), [params]);
  const fallback = `${to}${extra ? `?${extra}` : ""}${hash}`;
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    for (const [key, value] of new URLSearchParams(extra)) query.set(key, value);
    const search = query.toString();
    router.replace(`${to}${search ? `?${search}` : ""}${window.location.hash || hash}`);
  }, [router, to, extra, hash]);
  return <div className="max-w-xl rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
    <h1 className="text-lg font-semibold text-slate-900">{title} has moved</h1>
    <p role="status" className="mt-2 text-sm text-slate-600">This page moved to <Link className="font-medium text-blue-700 underline" href={fallback}>{label}</Link>. Taking you there…</p>
  </div>;
}
