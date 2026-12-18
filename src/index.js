// Device Hub: WebHID drivers for desk peripherals.
//
//     import { DRIVERS, requestDevice, grantedDevices } from './src/index.js';
//
// Each driver class has static id, label, filters and matches(device); create it
// with the HIDDevice, call open(), then its read/apply methods.

import { AulaSC380 } from './aula-sc380.js';
import { Ctrl87 } from './ctrl87.js';

export { Channel, DeviceError, sleep, hex } from './hid.js';
export * as sc380 from './aula-sc380.js';
export * as ctrl87 from './ctrl87.js';
export * as matrix from './matrix.js';
export { AulaSC380, Ctrl87 };

export const VERSION = '0.1.0';
export const DRIVERS = [AulaSC380, Ctrl87];

/** The driver class for a HIDDevice, or undefined. */
export const driverFor = (device) => DRIVERS.find((Driver) => Driver.matches(device));

export const supported = () => typeof navigator !== 'undefined' && 'hid' in navigator;

/** Asks the user to pick a device for Driver (needs a click); returns a driver or null. */
export async function requestDevice(Driver) {
  const devices = await navigator.hid.requestDevice({ filters: Driver.filters });
  const device = devices.find((d) => Driver.matches(d));
  return device ? new Driver(device) : null;
}

/** Drivers for devices the user already allowed this site to use. */
export async function grantedDevices() {
  const found = [];
  for (const device of await navigator.hid.getDevices()) {
    const Driver = driverFor(device);
    if (Driver && !found.some((d) => d.constructor === Driver)) found.push(new Driver(device));
  }
  return found;
}
