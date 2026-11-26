import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));

function run(command, args, capture = false) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed${capture ? `: ${result.stderr.trim()}` : ""}`,
    );
  }
  return capture ? result.stdout.trim() : "";
}

try {
  const [action = "check", ...options] = process.argv.slice(2);
  if (!["check", "build", "push"].includes(action)) {
    throw new Error(
      "Usage: node scripts/release.mjs check|build|push [--snapshot]",
    );
  }
  if (options.some((option) => option !== "--snapshot") || options.length > 1) {
    throw new Error("Only --snapshot is supported");
  }
  const snapshot = options.includes("--snapshot");
  if (snapshot && action === "push")
    throw new Error("Snapshot images cannot be published");
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  if (!/^\d+\.\d+\.\d+$/.test(version))
    throw new Error("Use a stable MAJOR.MINOR.PATCH version");
  const revision = run("git", ["rev-parse", "HEAD"], true);
  const dirty = run(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    true,
  );
  if (!snapshot) {
    if (dirty) throw new Error("Commit all project changes before release");
    const taggedRevision = run(
      "git",
      ["rev-parse", `refs/tags/v${version}^{commit}`],
      true,
    );
    if (taggedRevision !== revision)
      throw new Error(`v${version} must point to HEAD`);
  }
  const repository = process.env.PROOFING_IMAGE_REPOSITORY || "photo-proofing";
  if (
    !/^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)?$/.test(
      repository,
    )
  ) {
    throw new Error(
      "PROOFING_IMAGE_REPOSITORY must be a lowercase Docker Hub namespace/repository",
    );
  }
  if (action === "push" && !repository.includes("/")) {
    throw new Error(
      "Set PROOFING_IMAGE_REPOSITORY to your Docker Hub namespace/photo-proofing",
    );
  }
  const imageVersion = snapshot ? `${version}-snapshot` : version;
  const imageRevision = dirty ? `${revision}-dirty` : revision;
  const images = [
    { name: `${repository}:web-${imageVersion}`, dockerfile: "Dockerfile" },
    {
      name: `${repository}:backend-${imageVersion}`,
      dockerfile: "backend/Dockerfile",
    },
  ];
  if (action === "check") {
    console.log(
      JSON.stringify(
        { version: imageVersion, revision: imageRevision, images },
        null,
        2,
      ),
    );
  } else if (action === "build") {
    for (const image of images) {
      const args = [
        "build",
        "--file",
        image.dockerfile,
        "--tag",
        image.name,
        "--build-arg",
        `APP_VERSION=${imageVersion}`,
        "--build-arg",
        `VCS_REF=${imageRevision}`,
      ];
      if (image.dockerfile === "Dockerfile") {
        for (const key of [
          "S3_PUBLIC_ENDPOINT",
          "S3_BUCKET",
          "OSS_CUSTOM_ENDPOINTS",
        ]) {
          const value =
            process.env[key] ??
            (key === "S3_PUBLIC_ENDPOINT"
              ? "http://localhost:8333"
              : undefined);
          if (value !== undefined) args.push("--build-arg", `${key}=${value}`);
        }
      }
      run("docker", [...args, "."]);
    }
  } else {
    for (const image of images) {
      const [metadata] = JSON.parse(
        run("docker", ["image", "inspect", image.name], true),
      );
      if (
        metadata.Config.Labels?.["org.opencontainers.image.version"] !==
          version ||
        metadata.Config.Labels?.["org.opencontainers.image.revision"] !==
          revision
      ) {
        throw new Error(
          `${image.name} does not match the release commit; rebuild first`,
        );
      }
    }
    for (const image of images) run("docker", ["push", image.name]);
    for (const image of images) {
      console.log(
        run(
          "docker",
          ["image", "inspect", "--format", "{{json .RepoDigests}}", image.name],
          true,
        ),
      );
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
