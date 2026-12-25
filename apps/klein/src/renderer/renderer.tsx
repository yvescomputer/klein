import { createRoot } from "react-dom/client";
import { adoptAmbientAnimations } from "./ambient.js";
import { App } from "./app.js";
import { CrashNotice, ErrorBoundary } from "./error-boundary.js";
import { loadMath } from "./math-engine.js";
import { restoreTheme } from "./theme.js";

// Before the first frame, so a themed window doesn't open in Klein's colours.
restoreTheme();
adoptAmbientAnimations();

// KaTeX loads on demand; fetch it once the window is idle so a restored
// chat's formulas are usually ready before anyone scrolls to them.
const idle = (callback: () => void) =>
  typeof requestIdleCallback === "function" ? requestIdleCallback(callback, { timeout: 4_000 }) : setTimeout(callback, 1_500);
idle(() => void loadMath().catch(() => undefined));

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <ErrorBoundary
      fallback={(error) => (
        <div className="crash">
          <CrashNotice
            error={error}
            retryLabel="Reload window"
            title="Klein ran into a problem it couldn't recover from."
            onRetry={() => void window.klein.reload()}
          />
        </div>
      )}
    >
      <App />
    </ErrorBoundary>,
  );
}
