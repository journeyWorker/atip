// The output schemas of the reference tool `acme` as examples/2/core/schema-schemas-acme.*.json declares them (every
// schema of each operation but the derived `Input`): the JSON Schemas test/acme.ts gives its outputs, member for member.
import type { JsonSchema } from "../src/index.ts";

export const acmeSchemas: Record<string, Record<string, JsonSchema>> = {
  "build": {
    "BuildResult": {
      "type": "object",
      "required": [
        "artifacts"
      ],
      "properties": {
        "artifacts": {
          "type": "integer",
          "minimum": 0
        }
      },
      "additionalProperties": false
    },
    "BuildEvent": {
      "type": "object",
      "required": [
        "step",
        "status"
      ],
      "properties": {
        "step": {
          "type": "string"
        },
        "status": {
          "enum": [
            "started",
            "done"
          ]
        }
      },
      "additionalProperties": false
    }
  },
  "deploy_history": {
    "DeployHistoryReport": {
      "type": "object",
      "required": [
        "deployments"
      ],
      "properties": {
        "deployments": {
          "type": "array",
          "items": {
            "type": "object",
            "required": [
              "id",
              "environment",
              "state"
            ],
            "properties": {
              "id": {
                "type": "string"
              },
              "environment": {
                "type": "string"
              },
              "state": {
                "enum": [
                  "succeeded",
                  "failed",
                  "running"
                ]
              }
            },
            "additionalProperties": false
          }
        }
      },
      "additionalProperties": false
    }
  },
  "deploy_start": {
    "DeployAccepted": {
      "type": "object",
      "required": [
        "deployment",
        "environment",
        "state"
      ],
      "additionalProperties": false,
      "properties": {
        "deployment": {
          "type": "string",
          "description": "The identifier to follow with deploy_status"
        },
        "environment": {
          "type": "string"
        },
        "state": {
          "const": "accepted",
          "description": "Accepted, not done"
        }
      }
    }
  },
  "deploy_status": {
    "DeployStatus": {
      "type": "object",
      "required": [
        "deployment",
        "environment",
        "state"
      ],
      "additionalProperties": false,
      "properties": {
        "deployment": {
          "type": "string"
        },
        "environment": {
          "type": "string"
        },
        "state": {
          "enum": [
            "accepted",
            "running",
            "done",
            "failed",
            "cancelled"
          ]
        }
      }
    }
  },
  "filter_test": {
    "FilterTestReport": {
      "type": "object",
      "required": [
        "matched"
      ],
      "properties": {
        "matched": {
          "type": "integer",
          "minimum": 0
        }
      },
      "additionalProperties": false
    }
  },
  "lint": {
    "LintReport": {
      "type": "object",
      "required": [
        "files",
        "clean"
      ],
      "properties": {
        "files": {
          "type": "array",
          "items": {
            "type": "object",
            "required": [
              "path",
              "problems"
            ],
            "properties": {
              "path": {
                "type": "string"
              },
              "problems": {
                "type": "integer",
                "minimum": 0
              }
            },
            "additionalProperties": false
          }
        },
        "clean": {
          "type": "boolean"
        }
      },
      "additionalProperties": false
    }
  },
  "member_export": {
    "ExportReport": {
      "type": "object",
      "required": [
        "items"
      ],
      "properties": {
        "items": {
          "$ref": "#/schemas/ExportPage"
        }
      },
      "additionalProperties": false
    },
    "ExportPage": {
      "type": "object",
      "required": [
        "items",
        "total"
      ],
      "properties": {
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/schemas/ExportRow"
          }
        },
        "total": {
          "type": "integer",
          "minimum": 0
        }
      },
      "additionalProperties": false
    },
    "ExportRow": {
      "type": "object",
      "required": [
        "id",
        "name",
        "email"
      ],
      "properties": {
        "id": {
          "type": "integer"
        },
        "name": {
          "type": "string"
        },
        "email": {
          "type": "string"
        }
      },
      "additionalProperties": false
    },
    "ExportResult": {
      "description": "null when the team has not been exported yet.",
      "anyOf": [
        {
          "$ref": "#/schemas/ExportReport"
        },
        {
          "type": "null"
        }
      ]
    }
  },
  "member_find": {
    "MemberFindReport": {
      "type": "object",
      "required": [
        "members"
      ],
      "properties": {
        "members": {
          "type": "array",
          "items": {
            "type": "object",
            "required": [
              "id",
              "name"
            ],
            "properties": {
              "id": {
                "type": "integer"
              },
              "name": {
                "type": "string"
              }
            },
            "additionalProperties": false
          }
        }
      },
      "additionalProperties": false
    }
  },
  "member_list": {
    "MemberListReport": {
      "type": "object",
      "required": [
        "team",
        "members"
      ],
      "properties": {
        "team": {
          "type": "string"
        },
        "members": {
          "type": "array",
          "items": {
            "$ref": "#/schemas/MemberRow"
          }
        }
      },
      "additionalProperties": false
    },
    "MemberRow": {
      "type": "object",
      "description": "One member.",
      "required": [
        "id",
        "name",
        "profile",
        "tags",
        "owners"
      ],
      "properties": {
        "id": {
          "type": "integer"
        },
        "name": {
          "type": "string"
        },
        "profile": {
          "anyOf": [
            {
              "$ref": "#/schemas/Profile"
            },
            {
              "type": "null"
            }
          ]
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "owners": {
          "type": "array",
          "items": {
            "$ref": "#/schemas/Owner"
          }
        },
        "badge": {
          "description": "A structural enum on a member kept whole: allowed, since it is not a cut node (Annex F5).",
          "enum": [
            {
              "kind": "gold"
            },
            {
              "kind": "silver",
              "since": 2024
            }
          ]
        },
        "note": {
          "description": "Free-form note; never a whole Profile. Not a cut node, so projection leaves its schema, and the shared Profile it names, unchanged.",
          "not": {
            "$ref": "#/schemas/Profile"
          }
        },
        "display-name": {
          "type": "string",
          "description": "The name shown in the directory; its key is not an identifier, so its field path is [\"display-name\"]."
        },
        "attributes": {
          "description": "Free-form directory attributes: a map, so each key is selectable (Annex F3).",
          "type": "object",
          "additionalProperties": {
            "type": [
              "string",
              "number",
              "boolean"
            ]
          }
        },
        "labels": {
          "description": "Label sets, one map per source: an array of maps, so keys are selected through labels[] (Annex F3).",
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": {
              "type": "string"
            }
          }
        },
        "settings": {
          "description": "A map written with an empty properties member, as some schema generators emit it.",
          "type": "object",
          "properties": {},
          "additionalProperties": true
        }
      },
      "additionalProperties": false
    },
    "Profile": {
      "type": "object",
      "required": [
        "name",
        "email",
        "timezone"
      ],
      "properties": {
        "name": {
          "type": "string"
        },
        "email": {
          "type": "string"
        },
        "timezone": {
          "enum": [
            "UTC",
            "Asia/Seoul",
            "Europe/Berlin"
          ]
        }
      },
      "additionalProperties": false
    },
    "Owner": {
      "type": "object",
      "required": [
        "name",
        "email"
      ],
      "properties": {
        "name": {
          "type": "string"
        },
        "email": {
          "type": "string"
        }
      },
      "additionalProperties": false
    }
  },
  "member_purge": {
    "PurgeReport": {
      "type": "object",
      "required": [
        "team",
        "before",
        "committed",
        "effects"
      ],
      "additionalProperties": false,
      "properties": {
        "team": {
          "type": "string"
        },
        "before": {
          "type": "string"
        },
        "committed": {
          "type": "boolean"
        },
        "planDigest": {
          "type": "string",
          "description": "Present on a preview: the digest to commit with"
        },
        "effects": {
          "type": "array",
          "items": {
            "type": "object",
            "required": [
              "action",
              "target",
              "detail"
            ],
            "additionalProperties": false,
            "properties": {
              "action": {
                "enum": [
                  "delete",
                  "append"
                ]
              },
              "target": {
                "type": "string"
              },
              "detail": {
                "type": "string"
              }
            }
          }
        },
        "deleted": {
          "type": "integer",
          "minimum": 0,
          "description": "Present after a commit"
        }
      }
    }
  },
  "member_roster": {
    "RosterReport": {
      "type": "object",
      "required": [
        "member/list"
      ],
      "properties": {
        "member/list": {
          "type": "array",
          "items": {
            "$ref": "#/schemas/RosterRow"
          }
        }
      },
      "additionalProperties": false
    },
    "RosterRow": {
      "type": "object",
      "required": [
        "id",
        "name",
        "email"
      ],
      "properties": {
        "id": {
          "type": "integer"
        },
        "name": {
          "type": "string"
        },
        "email": {
          "type": "string"
        }
      },
      "additionalProperties": false
    }
  },
  "member_select": {
    "MemberSelectReport": {
      "type": "object",
      "required": [
        "members"
      ],
      "properties": {
        "members": {
          "type": "array",
          "items": {
            "type": "object",
            "required": [
              "id",
              "name",
              "tags",
              "role"
            ],
            "properties": {
              "id": {
                "type": "integer"
              },
              "name": {
                "type": "string"
              },
              "tags": {
                "type": "array",
                "items": {
                  "type": "string"
                }
              },
              "role": {
                "enum": [
                  "owner",
                  "maintainer",
                  "member"
                ]
              }
            },
            "additionalProperties": false
          }
        }
      },
      "additionalProperties": false
    }
  },
  "member_show": {
    "MemberShowReport": {
      "type": "object",
      "required": [
        "member"
      ],
      "properties": {
        "member": {
          "$ref": "#/schemas/MemberRow"
        }
      },
      "additionalProperties": false
    },
    "MemberRow": {
      "type": "object",
      "description": "One member.",
      "required": [
        "id",
        "name",
        "profile",
        "tags",
        "owners"
      ],
      "properties": {
        "id": {
          "type": "integer"
        },
        "name": {
          "type": "string"
        },
        "profile": {
          "anyOf": [
            {
              "$ref": "#/schemas/Profile"
            },
            {
              "type": "null"
            }
          ]
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "owners": {
          "type": "array",
          "items": {
            "$ref": "#/schemas/Owner"
          }
        }
      },
      "additionalProperties": false
    },
    "Profile": {
      "type": "object",
      "required": [
        "name",
        "email",
        "timezone"
      ],
      "properties": {
        "name": {
          "type": "string"
        },
        "email": {
          "type": "string"
        },
        "timezone": {
          "enum": [
            "UTC",
            "Asia/Seoul",
            "Europe/Berlin"
          ]
        }
      },
      "additionalProperties": false
    },
    "Owner": {
      "type": "object",
      "required": [
        "name",
        "email"
      ],
      "properties": {
        "name": {
          "type": "string"
        },
        "email": {
          "type": "string"
        }
      },
      "additionalProperties": false
    }
  },
  "member_tag": {
    "MemberTagReport": {
      "type": "object",
      "required": [
        "number",
        "tags",
        "unchanged"
      ],
      "properties": {
        "number": {
          "type": "integer"
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "unchanged": {
          "type": "boolean"
        }
      },
      "additionalProperties": false
    },
    "BatchMemberTagReport": {
      "type": "object",
      "description": "Deliberately permissive: the batch report schema applies whatever this says."
    }
  },
  "page_label": {
    "PageLabels": {
      "type": "object",
      "required": [
        "page",
        "labels",
        "changed"
      ],
      "additionalProperties": false,
      "properties": {
        "page": {
          "type": "string"
        },
        "labels": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "changed": {
          "type": "boolean",
          "description": "false when every label was there already and nothing was written"
        }
      }
    }
  }
};
