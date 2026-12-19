export function verdict(x: {
  parentFailed: boolean;
  fixedPassed: boolean;
  targetFailed: boolean;
  candidatePassed: boolean;
  testsFrozen: boolean;
  gate: string;
  sha: string;
  analyzed: string;
}): string {
  if (!x.parentFailed || !x.fixedPassed) {
    return "INCONCLUSIVE";
  }

  if (!x.targetFailed) {
    return "NOT_REPRODUCED";
  }

  if (!x.candidatePassed || !x.testsFrozen) {
    return "REJECTED";
  }

  if (x.gate !== "OK" || x.sha !== x.analyzed || !/^[0-9a-f]{40}$/.test(x.sha)) {
    return "UNVERIFIED";
  }

  return "REVIEW_READY";
}
