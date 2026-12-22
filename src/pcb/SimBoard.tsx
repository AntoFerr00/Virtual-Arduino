// The designed board in the simulator's 3D scene: lit LEDs, buttons that press, a USB cable to plug,
// and connector pads to wire external parts to.
import { PinHitbox } from '../UnoQBoard';
import type { ExternalComponent } from '../App';
import type { SimOutput } from '../circuit/simulator';
import { Board, Part } from './Board3dView.tsx';
import type { CustomBoard } from './simulate.ts';

interface Props {
  custom: CustomBoard;
  soldered: ExternalComponent[];
  sim?: SimOutput | null;
  selectedPin: { compId: string; pinId: string } | null;
  onPinClick: (compId: string, pinId: string) => void;
  onPinRightClick: (compId: string, pinId: string) => void;
  onSolderedState: (id: string, value: number) => void;
  onComponentSelect?: (id: string | null) => void;
}

export default function SimBoard({ custom, soldered, sim, selectedPin, onPinClick, onPinRightClick, onSolderedState, onComponentSelect }: Props) {
  const { design, analysis, lift, pins } = custom;
  const { w, h } = design.board;
  const live = new Map(soldered.map(c => [c.id, c]));
  return (
    <group>
      {/* the design is in millimetres, the scene in centimetres */}
      <group position={[-w / 20, lift, -h / 20]} scale={0.1}>
        <Board design={design} analysis={analysis} />
        {design.components.map(c => {
          const s = live.get(c.id);
          return (
            <Part key={c.id} design={design} c={c} live={s && {
              state: s.state, damaged: s.damaged, result: sim?.comps[c.id],
              onState: v => onSolderedState(c.id, v), onSelect: () => onComponentSelect?.(c.id),
            }} />
          );
        })}
      </group>
      {pins.map(pin => (
        <PinHitbox key={pin.id} pin={pin} selected={selectedPin?.compId === 'BOARD' && selectedPin.pinId === pin.id}
          onClick={() => onPinClick('BOARD', pin.id)} onRightClick={() => onPinRightClick('BOARD', pin.id)} />
      ))}
    </group>
  );
}
