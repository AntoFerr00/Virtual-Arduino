import { lazy, Suspense, useRef, useState } from 'react';
import App from './App';
import type { SimCircuit } from './pcb/fromCircuit.ts';

const PcbDesigner = lazy(() => import('./pcb/PcbDesigner.tsx'));

// The two halves of the program. Both stay mounted once opened, so neither loses its state (or a
// running sketch) while the other is on screen.
export default function Root() {
  const [mode, setMode] = useState<'simulator' | 'pcb'>('simulator');
  const [opened, setOpened] = useState(false);
  const circuit = useRef<SimCircuit | null>(null);
  return (
    <>
      <div style={{ display: mode === 'simulator' ? 'contents' : 'none' }}>
        <App circuitRef={circuit} onOpenPcb={() => { setOpened(true); setMode('pcb'); }} />
      </div>
      {opened && (
        <div style={{ display: mode === 'pcb' ? 'contents' : 'none' }}>
          <Suspense fallback={<div className="app-container" style={{ alignItems: 'center', justifyContent: 'center' }}>Loading the PCB designer…</div>}>
            <PcbDesigner active={mode === 'pcb'} getCircuit={() => circuit.current} onBack={() => setMode('simulator')} />
          </Suspense>
        </div>
      )}
    </>
  );
}
