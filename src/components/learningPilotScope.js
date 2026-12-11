const firstPilot = 'artifacts/default-app-id/users/paco_escuelalosmitos_com/recurringClasses/1779536427657';
const secondPilot = 'artifacts/default-app-id/users/paco_escuelalosmitos_com/recurringClasses/1788256365909';
const eliaPilot = 'artifacts/default-app-id/users/elia_escuelalosmitos_com/recurringClasses/1779877049723';

export function learningPilotClassPaths(primaryPath) {
  if (!primaryPath) return new Set();
  // Extend the current production pilot. An independent Preview keeps its own scope.
  return new Set(primaryPath === firstPilot ? [firstPilot, secondPilot, eliaPilot] : [primaryPath]);
}
