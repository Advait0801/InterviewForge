"use strict";

/** Everything the library throws on purpose. */
class GateError extends Error {}

/** A setting that makes no sense. */
class BadSetting extends GateError {}

/** The client has to wait. */
class TooManyRequests extends GateError {
  constructor(client, retryAfterMs) {
    super(`${client} has to wait ${retryAfterMs} ms`);
    this.client = client;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Checks a setting that has to be a whole number above zero, and returns it. */
function positive(name, value) {
  if (!Number.isInteger(value) || value < 1) throw new BadSetting(`${name} must be a whole number above 0`);
  return value;
}

module.exports = { GateError, BadSetting, TooManyRequests, positive };
