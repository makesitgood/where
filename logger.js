const logger = {
    info:  (msg, meta) => console.log( `[info]  ${msg}`, ...(meta ? [meta] : [])),
    warn:  (msg, meta) => console.warn( `[warn]  ${msg}`, ...(meta ? [meta] : [])),
    error: (msg, meta) => console.error(`[error] ${msg}`, ...(meta ? [meta] : [])),
};

module.exports = logger;
