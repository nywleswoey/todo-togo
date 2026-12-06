"use client";

import { useEffect, useState } from "react";
import { remindersOn, turnOnReminders } from "@/lib/push-client";
import styles from "./RemindersButton.module.css";

/** The control the phone owner taps before Android's Allow dialog. */
export default function RemindersButton() {
  const [state, setState] = useState<"checking" | "off" | "on">("checking");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    remindersOn()
      .then((on) => setState(on ? "on" : "off"))
      .catch(() => setState("off"));
  }, []);

  if (state !== "off") return null;

  async function enable() {
    setNote(null);
    const result = await turnOnReminders();
    if (result === "on") {
      setState("on");
      return;
    }
    if (result === "denied") setNote("Notifications stay off until you allow them.");
    else if (result === "unsupported") setNote("This browser cannot show reminders.");
    else setNote("Reminders are not set up on this server yet.");
  }

  return (
    <div className={styles.wrap}>
      <button type="button" className={styles.button} onClick={() => void enable()}>
        Turn on reminders
      </button>
      {note ? <p className={styles.note}>{note}</p> : null}
    </div>
  );
}
