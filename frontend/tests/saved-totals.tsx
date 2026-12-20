import React from 'react';
import '../src/index.css';
import { createRoot } from 'react-dom/client';
import PumpSavedTotalsPanel from '../src/components/PumpSavedTotalsPanel';
createRoot(document.getElementById('root')!).render(<PumpSavedTotalsPanel />);
