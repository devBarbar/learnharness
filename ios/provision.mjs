#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HARNESS_CONFIG_DIR = path.join(os.homedir(), ".config", "learnharness");
const SHARED_AI_LP_DIR = path.join(os.homedir(), ".config", "ai-life-planner");

const ASC_CONFIG_PATH = fs.existsSync(path.join(HARNESS_CONFIG_DIR, "asc-api-key", "config.json"))
  ? path.join(HARNESS_CONFIG_DIR, "asc-api-key", "config.json")
  : path.join(SHARED_AI_LP_DIR, "asc-api-key", "config.json");

const BASE_MANIFEST_PATH = fs.existsSync(path.join(HARNESS_CONFIG_DIR, "ios-signing", "manifest.json"))
  ? path.join(HARNESS_CONFIG_DIR, "ios-signing", "manifest.json")
  : path.join(SHARED_AI_LP_DIR, "ios-signing", "manifest.json");

const SIGNING_DIR = path.join(HARNESS_CONFIG_DIR, "ios-signing");
const APPSTORE_MANIFEST_PATH = path.join(SIGNING_DIR, "manifest-appstore.json");
const PROFILES_DIR = path.join(os.homedir(), "Library", "Developer", "Xcode", "UserData", "Provisioning Profiles");

const BUNDLE_ID = "dev.barbar.learnharness";
const APP_NAME = "Barbar Learning Harness";

function createAscJwt(keyId, issuerId, pem) {
  const b64u = (v) => Buffer.from(v).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
  const claims = b64u(JSON.stringify({ iss: issuerId, iat: now, exp: now + 900, aud: "appstoreconnect-v1" }));
  const sig = crypto
    .sign("sha256", Buffer.from(`${header}.${claims}`), { key: pem, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `${header}.${claims}.${sig}`;
}

async function ascRequest(jwt, method, endpoint, body) {
  const url = endpoint.startsWith("https://")
    ? endpoint
    : `https://api.appstoreconnect.apple.com/v1/${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const detail = json?.errors?.map((e) => `${e.title}: ${e.detail}`).join("; ") || text.slice(0, 400);
    throw new Error(`ASC ${method} ${endpoint} failed (HTTP ${res.status}): ${detail}`);
  }
  return json;
}

function getLocalDistCertSerial(keychainPath, preferredIdentity) {
  const candidates = [preferredIdentity, "Apple Distribution", "iPhone Distribution"].filter(Boolean);
  for (const name of candidates) {
    try {
      const pem = execFileSync("security", ["find-certificate", "-c", name, "-p", keychainPath], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (!pem.includes("BEGIN CERTIFICATE")) continue;
      const out = execFileSync("openssl", ["x509", "-noout", "-serial"], {
        input: pem,
        encoding: "utf8",
      }).trim();
      const match = out.match(/serial=([0-9A-Fa-f]+)/);
      if (match) return match[1].replace(/^0+/, "").toUpperCase();
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    `Could not find an Apple/iPhone Distribution certificate in ${keychainPath}. Tried: ${candidates.join(", ")}`,
  );
}

function parseProvisioningProfile(profilePath) {
  const xml = execFileSync("security", ["cms", "-D", "-i", profilePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const extract = (key) => {
    try {
      return execFileSync("plutil", ["-extract", key, "raw", "-o", "-", "-"], {
        input: xml,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "ignore"],
      }).trim();
    } catch {
      return "";
    }
  };
  return {
    uuid: extract("UUID"),
    name: extract("Name"),
    teamId: extract("TeamIdentifier.0"),
    appId: extract("Entitlements.application-identifier"),
    expirationDate: extract("ExpirationDate"),
  };
}

async function main() {
  if (process.platform !== "darwin") {
    throw new Error("sync-asc-appstore-profiles.mjs must run on macOS.");
  }
  if (!fs.existsSync(ASC_CONFIG_PATH)) {
    throw new Error(`ASC API key config not found at ${ASC_CONFIG_PATH}`);
  }
  if (!fs.existsSync(BASE_MANIFEST_PATH)) {
    throw new Error(`Base Distribution cert manifest not found at ${BASE_MANIFEST_PATH}`);
  }

  fs.mkdirSync(SIGNING_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(PROFILES_DIR, { recursive: true });

  const ascCfg = JSON.parse(fs.readFileSync(ASC_CONFIG_PATH, "utf8"));
  const pem = fs.readFileSync(ascCfg.keyPath, "utf8");
  const jwt = createAscJwt(ascCfg.keyId, ascCfg.issuerId, pem);

  const baseManifest = JSON.parse(fs.readFileSync(BASE_MANIFEST_PATH, "utf8"));
  const localSerial = getLocalDistCertSerial(baseManifest.keychainPath, baseManifest.codeSignIdentity);

  console.log(`Matching local Distribution certificate (${localSerial}) in App Store Connect...`);
  const certsRes = await ascRequest(jwt, "GET", "certificates?filter[certificateType]=IOS_DISTRIBUTION,DISTRIBUTION&limit=50");
  const distCert = certsRes.data.find(
    (c) => (c.attributes.serialNumber || "").replace(/^0+/, "").toUpperCase() === localSerial,
  );
  if (!distCert) {
    throw new Error(`Local Distribution cert (${localSerial}) not found in App Store Connect.`);
  }
  console.log(`  OK Certificate ${distCert.id} (${distCert.attributes.displayName})`);

  const bidRes = await ascRequest(jwt, "GET", `bundleIds?filter[identifier]=${BUNDLE_ID}&limit=50`);
  let bid = bidRes.data.find((b) => b.attributes.identifier === BUNDLE_ID);
  if (!bid) {
    console.log(`  + Registering Bundle ID ${BUNDLE_ID}...`);
    const created = await ascRequest(jwt, "POST", "bundleIds", {
      data: {
        type: "bundleIds",
        attributes: {
          identifier: BUNDLE_ID,
          name: APP_NAME,
          platform: "IOS",
        },
      },
    });
    bid = created.data;
  }

  // Pre-flight check: verify the App Store Connect App record exists before spending 10 minutes archiving
  const appsRes = await ascRequest(jwt, "GET", `apps?filter[bundleId]=${BUNDLE_ID}&limit=5`);
  if (!appsRes.data || appsRes.data.length === 0) {
    console.error("");
    console.error(`ACTION REQUIRED (one-time in App Store Connect):`);
    console.error(`No App record exists yet for bundle ID "${BUNDLE_ID}".`);
    console.error(`1. Open https://appstoreconnect.apple.com/apps -> + -> New App (iOS)`);
    console.error(`2. Pick Bundle ID "${BUNDLE_ID}", Name "${APP_NAME}", SKU "barbar-learnharness-ios"`);

    process.exit(2);
  }

  const profilesRes = await ascRequest(
    jwt,
    "GET",
    "profiles?filter[profileType]=IOS_APP_STORE&include=bundleId,certificates&limit=200",
  );
  const existingProfiles = profilesRes.data || [];
  const desiredName = `[learnharness] ${BUNDLE_ID} AppStore`;

  let profile = existingProfiles.find((p) => {
    if (p.attributes.profileState !== "ACTIVE") return false;
    const pBid = p.relationships?.bundleId?.data?.id;
    const pCerts = (p.relationships?.certificates?.data || []).map((c) => c.id);
    return pBid === bid.id && pCerts.includes(distCert.id);
  });

  if (!profile) {
    console.log(`  + Creating App Store provisioning profile for ${BUNDLE_ID}...`);
    const created = await ascRequest(jwt, "POST", "profiles", {
      data: {
        type: "profiles",
        attributes: {
          name: desiredName,
          profileType: "IOS_APP_STORE",
        },
        relationships: {
          bundleId: { data: { type: "bundleIds", id: bid.id } },
          certificates: { data: [{ type: "certificates", id: distCert.id }] },
        },
      },
    });
    profile = created.data;
  }

  const tmpProfile = path.join(SIGNING_DIR, `${BUNDLE_ID}.appstore.mobileprovision`);
  fs.writeFileSync(tmpProfile, Buffer.from(profile.attributes.profileContent, "base64"), { mode: 0o600 });
  const meta = parseProvisioningProfile(tmpProfile);
  const installedPath = path.join(PROFILES_DIR, `${meta.uuid}.mobileprovision`);
  fs.copyFileSync(tmpProfile, installedPath);
  fs.chmodSync(installedPath, 0o600);
  fs.unlinkSync(tmpProfile);

  const manifest = {
    projectFullName: "@devbarbar/learnharness",
    distribution: "APP_STORE",
    updatedAt: new Date().toISOString(),
    keychainPath: baseManifest.keychainPath,
    keychainPassPath: path.join(path.dirname(baseManifest.keychainPath), "keychain.pass"),
    codeSignIdentity: baseManifest.codeSignIdentity,
    teamId: meta.teamId,
    targets: {
      [BUNDLE_ID]: {
        uuid: meta.uuid,
        name: meta.name,
        teamId: meta.teamId,
        expirationDate: meta.expirationDate,
      },
    },
  };
  fs.writeFileSync(APPSTORE_MANIFEST_PATH, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  console.log(`OK App Store provisioning profile ready for ${BUNDLE_ID} -> ${meta.name}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
