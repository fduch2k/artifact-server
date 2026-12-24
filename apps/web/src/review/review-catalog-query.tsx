import {Cancel01Icon, Search01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useLayoutEffect, useRef, useState, type ReactNode} from "react";

import {catalogProperties, type CatalogProperty, type CatalogTagChoice} from "@/api/client";
import {highlightParts} from "./catalog-criteria.ts";
import type {ArtifactCatalog} from "./use-artifact-catalog.ts";

/** What a derived property says when it is read aloud. */
const propertyLabels = {
  archived: "from the archive",
  commented: "with comments",
  mine: "owned by you",
  public: "with a public link",
} satisfies Readonly<Record<CatalogProperty, string>>;

/** Tags the closed row may lay out; whatever does not fit waits behind "+N". */
const rowTagLimit = 12;

/** The one field that takes both words and tags, and the choices under it. */
export function CatalogQueryField({catalog}: {readonly catalog: ArtifactCatalog}) {
  const {criteria, query, searchInput, setQuery} = catalog;
  const selected = [
    ...criteria.tags.map((tag) => ({
      label: tag, name: `tag ${tag}`, remove: () => catalog.removeTag(tag),
    })),
    ...criteria.properties.map((property) => ({
      label: property, name: `filter ${property}`, remove: () => catalog.removeProperty(property),
    })),
  ];
  const removeLast = (): void => selected.at(-1)?.remove();
  return (
    <div className="as-catalog__tools">
      <div className="as-catalog-query">
        <HugeiconsIcon aria-hidden="true" icon={Search01Icon} strokeWidth={1.8} />
        <div aria-label="Chosen tags and filters" className="as-catalog-query__field" role="group">
          {selected.map(({label, name, remove}) => (
            <button
              aria-label={`Remove ${name}`}
              className="as-catalog-chip"
              key={name}
              onClick={() => {
                remove();
                searchInput.current?.focus();
              }}
              type="button"
            >
              <span>{label}</span>
              <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} strokeWidth={2} />
            </button>
          ))}
          <input
            aria-label="Search artifacts"
            maxLength={200}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Backspace" && query === "") {
                removeLast();
                return;
              }
              if (event.key !== "Escape" || query === "") return;
              event.stopPropagation();
              event.preventDefault();
              setQuery("");
            }}
            placeholder={selected.length === 0 ? "Name or tag…" : "Add tag or word…"}
            ref={searchInput}
            type="search"
            value={query}
          />
        </div>
        {query === "" ? null : (
          <button
            aria-label="Clear search"
            className="as-catalog-query__clear"
            onClick={() => {
              setQuery("");
              searchInput.current?.focus();
            }}
            type="button"
          >
            <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} strokeWidth={1.8} />
          </button>
        )}
      </div>
      <CatalogChoices catalog={catalog} />
    </div>
  );
}

function CatalogChoices({catalog}: {readonly catalog: ArtifactCatalog}) {
  const {answer, criteria, searchInput} = catalog;
  if (answer === null) return null;
  // A property every result already has would narrow nothing. Archived
  // artifacts are not among the results, so any at all are worth offering.
  const properties = catalogProperties.filter((property) =>
    !criteria.properties.includes(property)
      && answer.propertyCounts[property] > 0
      && (property === "archived" || answer.propertyCounts[property] < answer.total));
  if (answer.tagChoices.length === 0 && properties.length === 0) return null;
  const returnToField = (): void => searchInput.current?.focus();
  return (
    <div className="as-catalog-choices">
      {answer.tagChoices.length === 0 ? null : (
        <TagChoices
          // A new question starts from the short row again.
          key={`${criteria.tags.join(" ")}|${answer.choice}`}
          label={answer.choice === "matching" ? "Matching tags" : "Narrow by"}
          onChoose={({replaces, tag}) => {
            catalog.addTag(tag, replaces);
            returnToField();
          }}
          text={answer.choice === "matching" ? criteria.text : ""}
          choices={answer.tagChoices}
          total={answer.tagChoiceTotal}
        />
      )}
      {properties.length === 0 ? null : (
        <div aria-label="Filters" className="as-catalog-choices__row" role="group">
          {properties.map((property) => (
            <button
              aria-label={`Show only artifacts ${propertyLabels[property]}, ${answer.propertyCounts[property]}`}
              className="as-catalog-choice"
              data-derived="true"
              key={property}
              onClick={() => {
                catalog.addProperty(property);
                returnToField();
              }}
              type="button"
            >
              {property} <span>{answer.propertyCounts[property]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TagChoices({choices, label, onChoose, text, total}: {
  readonly choices: readonly CatalogTagChoice[];
  readonly label: string;
  readonly onChoose: (choice: CatalogTagChoice) => void;
  readonly text: string;
  readonly total: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const [fitting, setFitting] = useState(rowTagLimit);
  const shown = expanded ? choices : choices.slice(0, rowTagLimit);
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null || expanded) return undefined;
    const measure = (): void => {
      const tags = [...element.children].filter((child) => child instanceof HTMLElement);
      const top = tags[0]?.offsetTop;
      // The first tag stays even when the panel is too narrow for all of it.
      setFitting(Math.max(1, tags.filter((tag) => tag.offsetTop === top).length));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [choices, expanded]);
  const visible = expanded ? shown.length : Math.min(fitting, shown.length);
  const hidden = total - visible;
  return (
    <div>
      <p className="as-catalog-choices__label">{label}</p>
      <div className="as-catalog-choices__tags" data-expanded={expanded}>
        <div aria-label={label} className="as-catalog-choices__row" ref={row} role="group">
          {shown.map((choice, index) => (
            <button
              aria-label={`Add tag ${choice.tag}, ${choice.count} ${choice.count === 1 ? "artifact" : "artifacts"}`}
              className="as-catalog-choice"
              inert={index >= visible}
              key={choice.tag}
              onClick={() => onChoose(choice)}
              title={choice.tag}
              type="button"
            >
              <Highlighted text={text} value={choice.tag} /> <span>{choice.count}</span>
            </button>
          ))}
        </div>
        {expanded || hidden > 0 ? (
          <button
            aria-expanded={expanded}
            className="as-catalog-choices__more"
            onClick={() => setExpanded(!expanded)}
            type="button"
          >
            {expanded ? "Less" : <span aria-label={`Show ${hidden} more tags`}>+{hidden}</span>}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Mark where the typed words start a word of a name or a tag. */
export function Highlighted({text, value}: {
  readonly text: string;
  readonly value: string;
}): ReactNode {
  return highlightParts(value, text).map((part) => part.match
    ? <mark className="as-match" key={part.at}>{part.text}</mark>
    : part.text);
}
