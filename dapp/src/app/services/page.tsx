"use client";

import { MovedPage } from "@/components/MovedPage";

/** Device services now live in each device's details on Devices (keeps ?device=). */
export default function DeviceServicesMoved() {
  return <MovedPage title="Device services" to="/devices/" hash="#services" label="Devices (open a device, then Services)" />;
}
