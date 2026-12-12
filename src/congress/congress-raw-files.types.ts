/**
 * Senate roll call vote member from XML
 * Structure from senate.gov roll call vote XML files
 */
export type SenateRollCallVoteMember = {
    member_full: string;
    last_name: string;
    first_name: string;
    party: string;
    state: string;
    vote_cast: string;
    lis_member_id: string;
  }
  
  /**
   * Count of votes by type
   * Structure from senate.gov roll call vote XML files
   */
  export interface SenateRollCallVoteCount {
    yeas?: string | number;
    nays?: string | number;
    present?: string | number;
    absent?: string | number;
  }
  
  /** `<document>` of a Senate roll call: the measure voted on */
  export interface SenateRollCallVoteDocument {
    document_congress?: string | number;
    /** e.g. "S.J.Res.", "PN", "H.R." */
    document_type?: string;
    /** e.g. "197", "25-28" (nomination 25, part 28) */
    document_number?: string | number;
    document_name?: string;
    document_title?: string;
  }

  /** `<amendment>` of a Senate roll call */
  export interface SenateRollCallVoteAmendment {
    /** e.g. "S.Amdt. 2307" */
    amendment_number?: string;
    /** e.g. "S. 1582" */
    amendment_to_document_number?: string;
    amendment_to_amendment_number?: string;
    amendment_purpose?: string;
  }

  /** One `<vote>` (or en-bloc `<matter>`) row of a Senate vote menu */
  export interface SenateVoteMenuRow {
    vote_number: string | number;
    vote_date?: string;
    /** e.g. "S.J.Res. 197", "PN1272-16"; empty on an en-bloc row */
    issue?: string | number;
    question?: string;
    result?: string;
    title?: string;
    vote_tally?: { yeas?: string | number; nays?: string | number };
  }

  /**
   * Senate vote menu XML (`vote_menu_{congress}_{session}.xml`), parsed with
   * fast-xml-parser. An en-bloc vote leaves issue/question/result empty and
   * lists each measure under `<en_bloc><matter>`.
   */
  export interface SenateVoteMenuXml {
    vote_summary: {
      congress: string | number;
      session: string | number;
      congress_year?: string | number;
      votes?: {
        vote?: (SenateVoteMenuRow & { en_bloc?: { matter?: SenateVoteMenuRow | SenateVoteMenuRow[] } }) | Array<SenateVoteMenuRow & { en_bloc?: { matter?: SenateVoteMenuRow | SenateVoteMenuRow[] } }>;
      };
    };
  }

  /**
   * Senate roll call vote XML structure
   * Structure from senate.gov roll call vote XML files
   * Based on actual XML structure from https://www.senate.gov/legislative/LIS/roll_call_votes/
   * Parsed with fast-xml-parser which accurately represents the XML structure
   */
  export interface SenateRollCallVoteXml {
    roll_call_vote: {
      congress: string;
      session: string;
      congress_year: string;
      vote_number: string;
      vote_date: string;
      modify_date?: string;
      vote_question_text: string;
      vote_document_text?: string;
      vote_result_text: string;
      question?: string;
      vote_title?: string;
      majority_requirement?: string;
      vote_result: string;
      /** One per measure; an en-bloc vote repeats it (one per nomination, for example) */
      document?: SenateRollCallVoteDocument | SenateRollCallVoteDocument[];
      amendment?: SenateRollCallVoteAmendment | SenateRollCallVoteAmendment[];
      count: SenateRollCallVoteCount;
      tie_breaker?: {
        by_whom?: string;
        tie_breaker_vote?: string;
      };
      members: {
        /** A single member parses as an object, not an array */
        member: SenateRollCallVoteMember | SenateRollCallVoteMember[];
      };
    };
  }