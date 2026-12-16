// A classic script that tests add with page.addScriptTag. Long animation
// frames attribute script work to the URL of the script that registered the
// callback, so work done here is keyed by this fixed URL rather than by the
// hashed bundle, whose own load-time frames come and go between runs, or by
// code Playwright evaluates. Every element it adds is absolutely positioned,
// so its rect does not depend on font metrics.
(() => {
  const busy = (ms) => {
    const end = performance.now() + ms;

    while (performance.now() < end) {
      // Blocks the main thread for the whole duration.
    }
  };

  // Each frame runs in a timer of its own, so each is a separate long
  // animation frame.
  const longFrames = (count, ms) =>
    new Promise((resolve) => {
      let remaining = count;
      const next = () => {
        if (remaining === 0) {
          resolve();
          return;
        }

        remaining--;
        setTimeout(() => {
          busy(ms);
          next();
        }, 50);
      };
      next();
    });

  // The handler blocks for busyMs, so the click's event timing entry passes
  // the 16ms duration threshold. A soft navigation also adds visible text,
  // because Chromium reports one only when the URL change is followed by a
  // contentful paint the click caused.
  const addButton = ({ id, label, busyMs = 0, softNavigateTo }) => {
    const button = document.createElement('button');
    button.id = id;
    button.textContent = label;
    button.style.cssText =
      'position:absolute;left:1000px;top:8px;width:200px;height:40px';
    button.addEventListener('click', () => {
      busy(busyMs);

      if (softNavigateTo !== undefined) {
        history.pushState({}, '', softNavigateTo);
        const next = document.createElement('div');
        next.id = 'golden-next';
        next.style.cssText =
          'position:absolute;top:0;left:0;width:600px;height:200px;font:40px/50px monospace;background:#fff;overflow:hidden';
        next.textContent = 'Golden next page '.repeat(8);
        document.body.append(next);
      }
    });
    document.body.append(button);
  };

  const nextFrame = () =>
    new Promise((resolve) => requestAnimationFrame(() => resolve()));

  // Resolves after the box has been painted, so moving it later is a shift
  // rather than its first layout.
  const addShiftBox = async () => {
    const box = document.createElement('div');
    box.id = 'golden-cls-box';
    box.style.cssText =
      'position:absolute;top:0;left:0;width:100px;height:100px;background:#00c';
    document.body.append(box);
    await nextFrame();
    await nextFrame();
  };

  // One style change per frame, so each frame reports one layout shift.
  const shiftBox = async (frames, px) => {
    const box = document.getElementById('golden-cls-box');

    if (!box) {
      throw new Error('goldenAddShiftBox has not run');
    }

    for (let frame = 0; frame < frames; frame++) {
      box.style.top = frame % 2 === 0 ? `${px}px` : '0px';
      await nextFrame();
    }

    await nextFrame();
  };

  window.goldenLongFrames = longFrames;
  window.goldenAddButton = addButton;
  window.goldenAddShiftBox = addShiftBox;
  window.goldenShiftBox = shiftBox;
})();
