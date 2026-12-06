/* Service worker for assistant pushes. Classic script: the browser fetches it at /sw.js. */

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : {};
  const title = typeof data.title === "string" ? data.title : "Togo";
  const body = typeof data.body === "string" ? data.body : "";
  const url = data.url === "/today" ? "/today" : "/today";
  const requested = Array.isArray(data.actions) ? data.actions : [];
  // A phone that cannot show two buttons opens Today instead of offering Done and Snooze.
  const maxActions = typeof Notification !== "undefined" ? Notification.maxActions : 0;
  const actions =
    maxActions >= 2
      ? requested
          .filter((action) => action === "done" || action === "snooze")
          .map((action) => ({ action, title: action === "done" ? "Done" : "Snooze" }))
      : [];
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icons/icon-192.png",
      data: { url, todoId: typeof data.todoId === "string" ? data.todoId : null },
      actions,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const action = event.action;
  const data = event.notification.data || {};
  const target = new URL(data.url || "/today", self.location.origin).href;
  event.waitUntil(
    (async () => {
      if ((action === "done" || action === "snooze") && data.todoId) {
        const path =
          action === "done"
            ? `/api/todos/${data.todoId}`
            : `/api/todos/${data.todoId}/snooze`;
        const init =
          action === "done"
            ? {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ status: "done" }),
                credentials: "include",
              }
            : { method: "POST", credentials: "include" };
        try {
          await fetch(path, init);
        } catch {
          // Today still opens when the tap cannot reach the server.
        }
      }
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (!client.url.startsWith(self.location.origin)) continue;
        try {
          await client.navigate(target);
          return client.focus();
        } catch {
          // navigate rejects on a window this worker does not control.
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
