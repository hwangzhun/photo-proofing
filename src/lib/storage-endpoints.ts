const httpsOrigin =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function ossCustomEndpoints() {
  return [
    ...new Set(
      (process.env.OSS_CUSTOM_ENDPOINTS || "")
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => httpsOrigin.test(origin)),
    ),
  ];
}
