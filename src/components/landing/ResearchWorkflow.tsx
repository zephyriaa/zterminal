import { ProductFigure } from "./ProductFigure";
import { researchSteps } from "./landing-content";
import { WorkflowMotion } from "./WorkflowMotion";
import styles from "./landing.module.css";

function FilmOverlay({ stepIndex }: { stepIndex: number }) {
  if (stepIndex === 0) {
    // Beat 01 Observe: precision crosshair reticle & level line anchored inside the BTC/USDT chart plot.
    return (
      <svg
        className={`${styles.filmOverlay} ${styles.overlayObserve}`}
        viewBox="0 0 1600 920"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <line x1="205" y1="242" x2="862" y2="242" className={styles.filmDashLine} />
        <line x1="680" y1="126" x2="680" y2="758" className={styles.filmHairline} />
        <circle cx="680" cy="242" r="22" className={styles.filmReticleRing} />
        <circle cx="680" cy="242" r="5" className={styles.filmNode} />
        <rect x="758" y="202" width="90" height="28" rx="4" className={styles.filmTagBg} />
        <text x="803" y="221" textAnchor="middle" className={styles.filmTagText}>85,270</text>
      </svg>
    );
  }
  if (stepIndex === 1) {
    // Beat 02 Express: signal conduit connecting the EMA crossover directly into moving_average.py.
    return (
      <svg
        className={`${styles.filmOverlay} ${styles.overlayExpress}`}
        viewBox="0 0 1600 920"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <circle cx="680" cy="242" r="7" className={styles.filmNode} />
        <path
          d="M 680 242 C 830 242, 850 612, 976 612"
          className={styles.filmConduit}
        />
        <rect x="965" y="538" width="590" height="216" rx="8" className={styles.filmFocusRect} />
        <circle cx="976" cy="612" r="5" className={styles.filmNode} />
      </svg>
    );
  }
  if (stepIndex === 2) {
    // Beat 03 Test: crisp execution-gate frame over fees, slippage, sizing & fill assumptions.
    return (
      <svg
        className={`${styles.filmOverlay} ${styles.overlayTest}`}
        viewBox="0 0 1600 920"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <rect x="930" y="346" width="654" height="286" rx="8" className={styles.filmFocusRect} />
        <line x1="934" y1="360" x2="1580" y2="360" className={styles.filmScanLine} />
      </svg>
    );
  }
  if (stepIndex === 3) {
    // Beat 04 Inspect: framing brackets isolating the equity curve & trade return distribution.
    return (
      <svg
        className={`${styles.filmOverlay} ${styles.overlayInspect}`}
        viewBox="0 0 1600 920"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <path d="M 936 560 L 936 540 L 964 540" className={styles.filmBracket} />
        <path d="M 1554 540 L 1582 540 L 1582 560" className={styles.filmBracket} />
        <path d="M 936 862 L 936 882 L 964 882" className={styles.filmBracket} />
        <path d="M 1554 882 L 1582 882 L 1582 862" className={styles.filmBracket} />
        <rect x="936" y="540" width="646" height="342" rx="6" className={styles.filmSoftTint} />
      </svg>
    );
  }
  // Beat 05 Refine: provenance lock hairline across Source / Dataset / Result SHA-256 hashes.
  return (
    <svg
      className={`${styles.filmOverlay} ${styles.overlayRefine}`}
      viewBox="0 0 1600 920"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect x="936" y="574" width="626" height="118" rx="8" className={styles.filmFocusRect} />
      <circle cx="956" cy="600" r="4" className={styles.filmNode} />
      <circle cx="956" cy="624" r="4" className={styles.filmNode} />
      <circle cx="956" cy="648" r="4" className={styles.filmNode} />
    </svg>
  );
}

export function ResearchWorkflow() {
  return (
    <section
      id="research-loop"
      className={`${styles.workflow} ${styles.container}`}
      aria-labelledby="workflow-heading"
    >
      <div className={styles.sectionHeading}>
        <p className={styles.eyebrow}>01 / One continuous process</p>
        <h2 id="workflow-heading">
          Turn market ideas<br />into <em>evidence.</em>
        </h2>
        <p>
          Follow one archived BTC/USDT research run from chart observation to Python rule,
          explicit execution friction, report metrics, and SHA-256 provenance.
        </p>
      </div>

      <div className={styles.workflowLayout} data-workflow="" data-active-step="0" data-playing="false">
        <WorkflowMotion />

        <div className={styles.workflowChapters}>
          {researchSteps.map((step, index) => (
            <article
              id={`workflow-${step.id}`}
              key={step.id}
              className={styles.workflowChapter}
              data-workflow-step={index}
            >
              <p className={styles.chapterIndex}>
                <span>{String(index + 1).padStart(2, "0")}</span>
                {step.label}
              </p>
              <h3>{step.title}</h3>
              <p className={styles.chapterDescription}>{step.description}</p>
              <p className={styles.chapterDetail}>{step.detail}</p>
              <div className={styles.sequentialVisual}>
                <ProductFigure capture={step.capture} eager />
              </div>
            </article>
          ))}
        </div>

        <div className={styles.workflowStage}>
          <div className={styles.workflowStageInner}>
            <div className={styles.stageHeader}>
              <div className={styles.chapterTrack} role="group" aria-label="Workflow film chapters">
                {researchSteps.map((step, index) => (
                  <button
                    key={step.id}
                    type="button"
                    className={styles.chapterTab}
                    data-workflow-indicator={index}
                    aria-pressed={index === 0 ? "true" : "false"}
                  >
                    <b>{String(index + 1).padStart(2, "0")}</b>
                    <span>{step.label}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={styles.filmPlayButton}
                data-workflow-play=""
                aria-pressed="false"
                aria-label="Play workflow film sequence"
              >
                <span className={styles.filmPlayIcon} aria-hidden="true" />
                <span data-workflow-play-label="">Play film</span>
              </button>
            </div>

            <div className={styles.cinemaBezel}>
              <div className={styles.cinemaMetaBar} aria-hidden="true">
                {researchSteps.map((step, index) => (
                  <span key={step.id} className={styles.cinemaMetaTag} data-workflow-meta={index}>
                    {step.stageTag}
                  </span>
                ))}
                <span className={styles.cinemaProgressTrack}>
                  <span className={styles.cinemaProgressFill} />
                </span>
              </div>

              <div className={styles.workflowScreens}>
                {researchSteps.map((step, index) => (
                  <div
                    key={step.id}
                    className={styles.workflowScreen}
                    data-workflow-screen={index}
                  >
                    <div className={styles.cinemaCamera}>
                      <ProductFigure capture={step.capture} eager bare />
                      <FilmOverlay stepIndex={index} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className={styles.workflowFootnoteRow}>
              <p className={styles.workflowFootnote}>
                Real ZTerminal capture · Archived BTC/USDT 1h · 2,160 closed bars · Historical simulation, not a forecast.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
