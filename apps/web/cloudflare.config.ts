export default {
  worker: {
    name: "autoup-web",
    entrypoint: "vinext/server/app-router-entry",
    compatibilityDate: "2026-12-22",
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    assets: {
      notFoundHandling: "none",
    },
    env: {
      ASSETS: {
        type: "assets",
      },
    },
  },
};
