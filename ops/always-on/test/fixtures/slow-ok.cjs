"use strict";
// Slow but successful cycle: gives the supervisor a run to overlap or stop.
setTimeout(() => {
  console.log(JSON.stringify({ event: "cycle", marketsCreated: 0, settledOnTime: 1, held: 0 }));
}, 500);
