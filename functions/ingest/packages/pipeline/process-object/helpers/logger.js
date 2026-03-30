export function createLogger(component) {
  return {
    info(event, fields = {}) {
      console.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: "info",
          component,
          event,
          ...fields
        })
      );
    },

    error(event, fields = {}) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: "error",
          component,
          event,
          ...fields
        })
      );
    }
  };
}
