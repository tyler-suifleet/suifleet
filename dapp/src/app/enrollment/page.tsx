"use client";

import { MovedPage } from "@/components/MovedPage";

/** Enrollment now lives on Devices, under Add devices. */
export default function EnrollmentMoved() {
  return <MovedPage title="Enrollment" to="/devices/" params={{ add: "1" }} label="Devices → Add devices" />;
}
