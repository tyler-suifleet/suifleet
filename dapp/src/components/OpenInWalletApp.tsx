"use client";
import { useEffect, useState } from "react";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { BTN_SECONDARY } from "@/components/buttons";

/**
 * True when a wallet is injected into this page: a browser extension, or a wallet app's own
 * browser. Per the Wallet Standard such wallets announce themselves through window events;
 * the built-in Slush web wallet and Google sign-in register in-page and never do.
 */
export function watchInjectedWallets(target: Window, onFound: () => void) {
  const register = () => { onFound(); return () => {}; };
  const api = { register };
  const listener = (event: Event) => { const callback = (event as CustomEvent).detail; if (typeof callback === "function") callback(api); };
  target.addEventListener("wallet-standard:register-wallet", listener);
  target.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  return () => target.removeEventListener("wallet-standard:register-wallet", listener);
}

/** A phone or tablet browser (iPadOS reports a Mac with touch). */
export function isMobileBrowser(userAgent: string, touchPoints: number) {
  return /iPhone|iPad|iPod|Android/i.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
}

/** Slush's documented universal link: opens this page in the Slush app's browser, or Slush on the web if the app is missing. */
export function slushBrowseUrl(pageUrl: string) {
  const url = new URL(pageUrl);
  if (url.protocol !== "https:") throw new Error("Only https pages can open in a wallet app");
  return `https://my.slush.app/browse/${url.href}`;
}

/**
 * Phone browsers have no wallet extensions, and a wallet app cannot connect to a page open in
 * Safari or Chrome. Offer to reopen this page inside the Slush app, where it connects directly.
 * Hidden on computers, when signed in, and inside a wallet app's browser (its wallet is listed).
 */
export function OpenInWalletApp({ className = "" }: { className?: string }) {
  const account = useCurrentAccount();
  const [href, setHref] = useState<string>(), [injected, setInjected] = useState(false);
  useEffect(() => {
    if (!isMobileBrowser(navigator.userAgent, navigator.maxTouchPoints ?? 0) || location.protocol !== "https:") return;
    setHref(slushBrowseUrl(location.href));
    return watchInjectedWallets(window, () => setInjected(true));
  }, []);
  if (!href || account || injected) return null;
  return <div className={`rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600 shadow-sm ${className}`}>
    <p className="font-medium text-slate-900">Using the Slush app on this phone?</p>
    <p className="mt-1">A wallet app can&apos;t connect to a page open in your phone&apos;s browser. Open SuiFleet inside Slush instead, then sign in there.</p>
    <a href={href} className={`${BTN_SECONDARY} mt-3`}>Open in Slush</a>
  </div>;
}
