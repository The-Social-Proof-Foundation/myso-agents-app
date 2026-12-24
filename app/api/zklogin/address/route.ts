import { genAddressSeed } from "@socialproof/myso/zklogin";
import { NextResponse } from "next/server";
import { zkLoginSaltOrigin } from "@/src/server/zklogin-service";

function jwtPayload(token: string): { sub?: string; iss?: string; aud?: string | string[] } {
    const part = token.split(".")[1] ?? "";
    const padded = part.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(padded, "base64").toString("utf8");
    return JSON.parse(json) as { sub?: string; iss?: string; aud?: string | string[] };
}

/**
 * Return the official account address for this sign-in. zkLogin is one member of a social account, so the
 * raw zkLogin address is not the account address. The account must carry this login's address seed.
 */
export async function POST(request: Request) {
    const authorization = request.headers.get("authorization");
    if (!authorization?.toLowerCase().startsWith("bearer ")) {
        return NextResponse.json({ error: "Bearer token required" }, { status: 401 });
    }
    const accessToken = authorization.slice(authorization.indexOf(" ") + 1).trim();
    const saltResponse = await fetch(`${zkLoginSaltOrigin()}/zklogin-salt`, {
        headers: { authorization },
        cache: "no-store",
    });
    if (!saltResponse.ok) return new NextResponse(await saltResponse.text(), { status: saltResponse.status });
    const saltRow = (await saltResponse.json()) as { salt?: string; iss?: string; aud?: string };
    if (!saltRow.salt || !saltRow.iss || !saltRow.aud) {
        return NextResponse.json({ error: "zkLogin salt is incomplete" }, { status: 409 });
    }
    const sessionSub = jwtPayload(accessToken).sub;
    const prefix = `${saltRow.iss}:`;
    if (!sessionSub?.startsWith(prefix)) {
        return NextResponse.json({ error: "Session does not match this zkLogin account" }, { status: 403 });
    }
    const claimValue = sessionSub.slice(prefix.length);
    if (!claimValue) return NextResponse.json({ error: "Session subject is missing" }, { status: 403 });
    const body = (await request.json().catch(() => ({}))) as { id_token?: string };
    if (body.id_token) {
        const claims = jwtPayload(body.id_token);
        const aud = Array.isArray(claims.aud) ? claims.aud[0] : claims.aud;
        if (claims.iss !== saltRow.iss || claims.sub !== claimValue || aud !== saltRow.aud) {
            return NextResponse.json({ error: "OAuth token does not match this zkLogin account" }, { status: 403 });
        }
    }
    const accountResponse = await fetch(`${zkLoginSaltOrigin()}/account`, {
        headers: { authorization },
        cache: "no-store",
    });
    if (accountResponse.status === 404) {
        return NextResponse.json({ error: "Create your account in the MySocial app first, then sign in here." }, { status: 404 });
    }
    if (!accountResponse.ok) return NextResponse.json({ error: "Could not load your MySocial account." }, { status: accountResponse.status });
    const account = (await accountResponse.json()) as { address?: string; kind?: string; members?: { zkLogin?: { addressSeed?: string } } };
    const addressSeed = genAddressSeed(saltRow.salt, "sub", claimValue, saltRow.aud).toString();
    if (!account.address || account.kind !== "social" || account.members?.zkLogin?.addressSeed !== addressSeed) {
        return NextResponse.json({ error: "This account's sign-in doesn't match its zkLogin member." }, { status: 403 });
    }
    return NextResponse.json({ address: account.address });
}
