import React from 'react';
import '../src/index.css';
import { createRoot } from 'react-dom/client';
import PumpAutomaticOperationPanel from '../src/components/PumpAutomaticOperationPanel';
createRoot(document.getElementById('root')!).render(<PumpAutomaticOperationPanel />);
