import { createRoot } from 'react-dom/client';
import { OpenInWalletApp } from '@/components/OpenInWalletApp';
export const useCurrentAccount = () => window.__account ?? null;
createRoot(document.getElementById('root')).render(<OpenInWalletApp />);
