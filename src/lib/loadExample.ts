import { useCadStore } from '../store/useCadStore';
import { ensureAllSnaps } from '../services/visuals';
import { buildExampleRobot, EXAMPLE_KINDS, exampleSkus, type ExampleKind } from './example';
import { viewportBus } from '../viewport/Viewport';

/** Load an example drivetrain (fetches the real parts' snap points first). */
export async function loadExample(kind: ExampleKind = 'mecanum') {
  const st = useCadStore.getState();
  const S = exampleSkus(st.catalog);
  await ensureAllSnaps(Object.values(S).concat(['2812-0004-0007']));
  try {
    const robot = buildExampleRobot(useCadStore.getState().catalog, kind);
    useCadStore.getState().setInstances(robot);
    const name = EXAMPLE_KINDS.find((k) => k.kind === kind)?.name ?? 'example';
    useCadStore.getState().toast(`Loaded the ${name} example drivetrain (${robot.length} goBILDA parts) — every screw was placed by Smart Fasten. Try it in Live Test (L).`, 'ok');
    setTimeout(() => viewportBus.fit(), 60);
  } catch (e) {
    useCadStore.getState().toast(`Could not build the example: ${(e as Error).message}`, 'error');
  }
}
