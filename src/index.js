// Device Hub: WebHID drivers for desk peripherals.
//
//     import { DRIVERS, requestDevice, grantedDevices } from './src/index.js';
//
// Each driver class has static id, label, summary, filters and matches(device);
// create it with the HIDDevice, call open(), then its read/apply methods. A new
// device is one more driver file added to DRIVERS.

import { AulaSC380 } from './aula-sc380.js';
import { Ctrl87 } from './ctrl87.js';
import { AL80Screen } from './al80-screen.js';

export { Channel, DeviceError, sleep, hex } from './hid.js';
export { Bridge, RemoteHIDDevice, HELPER_URL, HELPER_PORT } from './bridge.js';
export * as sc380 from './aula-sc380.js';
export * as ctrl87 from './ctrl87.js';
export * as matrix from './matrix.js';
export * as al80 from './al80-screen.js';
export { AulaSC380, Ctrl87, AL80Screen };

export const VERSION = '0.3.0';
export const DRIVERS = [AulaSC380, Ctrl87, AL80Screen];

/** Same driver and same vendor:product, i.e. one physical link (a receiver can be several HIDDevices). */
export const sameLink = (a, b) => a.constructor === b.constructor
  && a.device.vendorId === b.device.vendorId && a.device.productId === b.device.productId;

/** The driver class for a HIDDevice, or undefined. */
export const driverFor = (device) => DRIVERS.find((Driver) => Driver.matches(device));

export const supported = () => typeof navigator !== 'undefined' && 'hid' in navigator;

/** Asks the user to pick a device for Driver (needs a click); returns a driver or null. */
export async function requestDevice(Driver) {
  const devices = await navigator.hid.requestDevice({ filters: Driver.filters });
  const device = devices.find((d) => Driver.matches(d));
  return device ? new Driver(device) : null;
}

/** One picker listing every supported device (needs a click); returns drivers for the chosen ones. */
export async function requestAnyDevice() {
  const devices = await navigator.hid.requestDevice({ filters: DRIVERS.flatMap((Driver) => Driver.filters) });
  const found = [];
  for (const device of devices) {
    const Driver = driverFor(device);
    const driver = Driver && new Driver(device);
    if (driver && !found.some((d) => sameLink(d, driver))) found.push(driver);
  }
  return found;
}

/** Drivers for devices the user already allowed this site to use. */
export async function grantedDevices() {
  const found = [];
  for (const device of await navigator.hid.getDevices()) {
    const Driver = driverFor(device);
    const driver = Driver && new Driver(device);
    if (driver && !found.some((d) => sameLink(d, driver))) found.push(driver);
  }
  return found;
}
