function pillGlide(nav, onChange) {
  const ind = nav.querySelector(".pill-ind");
  const items = [...nav.querySelectorAll("a,button")];
  const calme = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let x = 0, w = 0, vx = 0, vw = 0, tx = 0, tw = 0, raf = 0, navTimer = 0;

  const pas = () => {
    vx = (vx + (tx - x) * .16) * .72; x += vx;
    vw = (vw + (tw - w) * .16) * .72; w += vw;
    const incl = Math.max(-18, Math.min(18, -vx * 1.4));
    ind.style.width = w + "px";
    ind.style.transform = `translateX(${x}px) skewX(${incl}deg) scaleY(${1 - Math.min(.12, Math.abs(vx) * .01)})`;
    if (Math.abs(tx - x) > .2 || Math.abs(vx) > .1 || Math.abs(tw - w) > .2) raf = requestAnimationFrame(pas);
    else { x = tx; w = tw; ind.style.transform = `translateX(${x}px)`; ind.style.width = w + "px"; }
  };

  const placer = (b, instant) => {
    tx = b.offsetLeft; tw = b.offsetWidth;
    ind.style.top = b.offsetTop + "px"; ind.style.height = b.offsetHeight + "px";
    if (instant || calme) { x = tx; w = tw; vx = vw = 0; }
    cancelAnimationFrame(raf); pas();
  };

  const actif = () => items.find(i => i.classList.contains("on")) || items[0];

  const choisir = b => {
    items.forEach(i => {
      i.classList.toggle("on", i === b);
      if (i.tagName === "BUTTON") i.setAttribute("aria-pressed", i === b);
    });
    placer(b);
    if (onChange) onChange(b.dataset.t);
  };

  items.forEach(b => b.addEventListener("click", e => {
    if (b.classList.contains("on")) return e.preventDefault();
    // ✅ FIX #2 : annule le timer de navigation précédent
    clearTimeout(navTimer);
    if (b.href) {
      e.preventDefault();
      choisir(b);
      navTimer = setTimeout(() => { location.href = b.href; }, calme ? 0 : 280);
    } else {
      choisir(b);
    }
  }));

  // ✅ FIX #17 : ResizeObserver debounced, ne boucle plus
  let roRaf = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(roRaf);
    roRaf = requestAnimationFrame(() => placer(actif(), true));
  }).observe(nav);

  placer(actif(), true);
  if (onChange) onChange(actif().dataset.t);
}

document.querySelectorAll(".pills:not([data-manuel])").forEach(n => pillGlide(n));