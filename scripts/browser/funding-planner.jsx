import { createRoot } from 'react-dom/client';
import { FundingPlanner } from '@/components/FundingPlanner';
export const useCostQuote = () => ({ quote: undefined });
window.__estimates = [];
createRoot(document.getElementById('root')).render(<FundingPlanner defaultDevices={3} onEstimate={e => e && window.__estimates.push(e)} />);
