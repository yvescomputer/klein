// Scan the isolated test copy only. Never print DOM text, accessible names,
// paths, HTML or selectors. Failure reports contain rule IDs and counts.
module.exports = async function accessibility(js) {
  await js(require("axe-core").source + "\n;void 0");
  const failures = [];
  async function checkAccessibility(name, selector) {
    const violations = await js(`(async () => {
      const region = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e => e.checkVisibility());
      if (!region) throw new Error("Accessibility region is hidden or missing");
      // Text that is still fading in has less contrast than the text people read.
      await Promise.all(document.getAnimations()
        .filter(a => a.playState === "running" && !(a.timeline instanceof ScrollTimeline) && a.effect.getComputedTiming().endTime !== Infinity)
        .map(a => a.finished.catch(() => {})));
      const result = await axe.run(region, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        resultTypes: ["violations"]
      });
      return result.violations.map(({ id, nodes }) => ({
        id,
        count: nodes.length
      }));
    })()`);
    if (violations.length) {
      console.log("Accessibility", name, JSON.stringify(violations));
      failures.push(name);
    }
  }
  return { checkAccessibility, failures };
};
