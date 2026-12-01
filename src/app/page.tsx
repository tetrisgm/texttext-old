import type { Metadata } from "next";
import Link from "next/link";
import { GitHubStarButton } from "@/components/GitHubStarButton";
import { LandingFooter } from "@/components/LandingFooter";
import { LandingHeader } from "@/components/LandingHeader";
import { getCurrentUser } from "@/lib/session";
import styles from "./landing.module.css";

export const dynamic = "force-dynamic";

const description = "A private project notebook for shared notes, decisions, and work with Claude Code and Codex CLI.";

export const metadata: Metadata = {
  description,
  openGraph: { title: "TextText", description, siteName: "TextText", type: "website", url: "/" },
  twitter: { card: "summary_large_image", title: "TextText", description },
};

function ProjectPreview() {
  return (
    <figure className={styles.preview}>
      <div className={styles.previewFrame}>
        <div className={styles.previewBar}>
          <strong>Fieldwork</strong>
          <span>Project notebook</span>
        </div>
        <div className={styles.previewLayout}>
          <div className={styles.previewNotes}>
            <ul aria-label="Example notebook contents">
              <li>Launch brief</li>
              <li className={styles.selected}>Decisions</li>
              <li>Open tasks</li>
            </ul>
          </div>
          <article className={styles.decision}>
            <p className={styles.decisionType}>Decision</p>
            <h2>Keep raw field notes for 30 days</h2>
            <p>Weekly reviews often need the original observations. Delete the raw notes after review and keep the approved summary.</p>
            <dl className={styles.decisionDetails}>
              <div><dt>Source</dt><dd>Research review, May 14</dd></div>
              <div><dt>Follow-up</dt><dd>Sam to review the retention rule</dd></div>
            </dl>
            <p className={styles.attribution}>Captured by Claude Code with project memory on</p>
          </article>
        </div>
      </div>
      <figcaption>Example project notebook</figcaption>
    </figure>
  );
}

export default async function Home() {
  const signedIn = Boolean(await getCurrentUser());

  return (
    <main className="texttext-landing">
      <LandingHeader signedIn={signedIn} />

      <section className={styles.hero}>
        <div className={styles.intro}>
          <h1>The project notebook for people and agents.</h1>
          <p>Keep project notes, decisions, and open tasks together. Share a note with a teammate or let a connected agent pick up the work with the context behind it.</p>
          <div className={styles.actions}>
            <a className="texttext-landing-primary" href={signedIn ? "/start?to=home" : "/start"}>
              {signedIn ? "Open your workspace" : "Start a workspace"}
            </a>
            <Link className={styles.secondary} href="/connect">Connect an agent</Link>
          </div>
        </div>
        <ProjectPreview />
      </section>

      <section className={styles.details} aria-label="Using TextText">
        <article>
          <h2>Pick up where the project left off.</h2>
          <div>
            <p>Turn on project memory and give Claude Code or Codex CLI the standing instruction in TextText. A connected agent can record an agreed decision with its reason and source. A fresh session can find it again and update the same note when the decision changes.</p>
            <Link className={styles.textLink} href="/connect#project-memory-heading">Set up project memory</Link>
          </div>
        </article>
        <article>
          <h2>Work together in the note.</h2>
          <div>
            <p>Invite people to edit a note in real time. Authorized agents can read it and make targeted edits. You can keep a portable TextPack copy of your work.</p>
            <Link className={styles.textLink} href="/security">See how access works</Link>
          </div>
        </article>
      </section>

      <section className={styles.desktop} aria-label="TextText desktop and source">
        <div>
          <h2>TextText on desktop</h2>
          <Link className={styles.textLink} href="/download">Desktop availability</Link>
        </div>
        <GitHubStarButton />
      </section>
      <LandingFooter />
    </main>
  );
}
