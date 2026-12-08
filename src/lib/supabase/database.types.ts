export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.17"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      admin_profiles: {
        Row: {
          created_at: string
          email: string
          full_name: string
          id: string
        }
        Insert: {
          created_at?: string
          email: string
          full_name: string
          id: string
        }
        Update: {
          created_at?: string
          email?: string
          full_name?: string
          id?: string
        }
        Relationships: []
      }
      attendees: {
        Row: {
          checked_in: boolean
          checked_in_at: string | null
          checked_in_by: string | null
          email: string | null
          full_name: string
          id: string
          invitation_id: string
          is_primary: boolean
          is_walk_in: boolean
          qr_token: string | null
          review_reason: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: Database["public"]["Enums"]["attendee_status_enum"]
          submitted_at: string
        }
        Insert: {
          checked_in?: boolean
          checked_in_at?: string | null
          checked_in_by?: string | null
          email?: string | null
          full_name: string
          id?: string
          invitation_id: string
          is_primary?: boolean
          is_walk_in?: boolean
          qr_token?: string | null
          review_reason?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["attendee_status_enum"]
          submitted_at?: string
        }
        Update: {
          checked_in?: boolean
          checked_in_at?: string | null
          checked_in_by?: string | null
          email?: string | null
          full_name?: string
          id?: string
          invitation_id?: string
          is_primary?: boolean
          is_walk_in?: boolean
          qr_token?: string | null
          review_reason?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["attendee_status_enum"]
          submitted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "attendees_invitation_id_fkey"
            columns: ["invitation_id"]
            isOneToOne: false
            referencedRelation: "invitations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendees_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "organizer_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_log_entries: {
        Row: {
          action: string
          actor_id: string | null
          actor_type: Database["public"]["Enums"]["audit_actor_type_enum"]
          created_at: string
          entity_id: string
          entity_type: string
          id: string
          new_value: Json | null
          old_value: Json | null
          reason: string | null
        }
        Insert: {
          action: string
          actor_id?: string | null
          actor_type: Database["public"]["Enums"]["audit_actor_type_enum"]
          created_at?: string
          entity_id: string
          entity_type: string
          id?: string
          new_value?: Json | null
          old_value?: Json | null
          reason?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_type?: Database["public"]["Enums"]["audit_actor_type_enum"]
          created_at?: string
          entity_id?: string
          entity_type?: string
          id?: string
          new_value?: Json | null
          old_value?: Json | null
          reason?: string | null
        }
        Relationships: []
      }
      checkin_assignments: {
        Row: {
          auth_user_id: string | null
          created_at: string
          event_id: string
          id: string
          invited_by: string
          staff_email: string
          status: Database["public"]["Enums"]["checkin_assignment_status_enum"]
          updated_at: string
        }
        Insert: {
          auth_user_id?: string | null
          created_at?: string
          event_id: string
          id?: string
          invited_by?: string
          staff_email: string
          status?: Database["public"]["Enums"]["checkin_assignment_status_enum"]
          updated_at?: string
        }
        Update: {
          auth_user_id?: string | null
          created_at?: string
          event_id?: string
          id?: string
          invited_by?: string
          staff_email?: string
          status?: Database["public"]["Enums"]["checkin_assignment_status_enum"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "checkin_assignments_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "checkin_assignments_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "organizer_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      email_logs: {
        Row: {
          attendee_id: string | null
          created_at: string
          event_id: string | null
          id: string
          invitation_id: string | null
          provider_message_id: string | null
          recipient_email: string
          sent_at: string | null
          status: Database["public"]["Enums"]["email_log_status_enum"]
          type: string
        }
        Insert: {
          attendee_id?: string | null
          created_at?: string
          event_id?: string | null
          id?: string
          invitation_id?: string | null
          provider_message_id?: string | null
          recipient_email: string
          sent_at?: string | null
          status?: Database["public"]["Enums"]["email_log_status_enum"]
          type: string
        }
        Update: {
          attendee_id?: string | null
          created_at?: string
          event_id?: string | null
          id?: string
          invitation_id?: string | null
          provider_message_id?: string | null
          recipient_email?: string
          sent_at?: string | null
          status?: Database["public"]["Enums"]["email_log_status_enum"]
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_logs_attendee_id_fkey"
            columns: ["attendee_id"]
            isOneToOne: false
            referencedRelation: "attendees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_logs_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_logs_invitation_id_fkey"
            columns: ["invitation_id"]
            isOneToOne: false
            referencedRelation: "invitations"
            referencedColumns: ["id"]
          },
        ]
      }
      events: {
        Row: {
          address: string | null
          capacity: number
          city: string | null
          cover_image_url: string | null
          created_at: string
          deleted_at: string | null
          description: string | null
          ends_at: string
          event_timezone: string
          id: string
          location_url: string | null
          organizer_id: string
          rsvp_deadline: string
          slug: string
          starts_at: string
          status: Database["public"]["Enums"]["event_status_enum"]
          title: string
          updated_at: string
          venue_name: string | null
          visibility_mode: Database["public"]["Enums"]["event_visibility_enum"]
        }
        Insert: {
          address?: string | null
          capacity: number
          city?: string | null
          cover_image_url?: string | null
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          ends_at: string
          event_timezone?: string
          id?: string
          location_url?: string | null
          organizer_id?: string
          rsvp_deadline: string
          slug: string
          starts_at: string
          status?: Database["public"]["Enums"]["event_status_enum"]
          title: string
          updated_at?: string
          venue_name?: string | null
          visibility_mode: Database["public"]["Enums"]["event_visibility_enum"]
        }
        Update: {
          address?: string | null
          capacity?: number
          city?: string | null
          cover_image_url?: string | null
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          ends_at?: string
          event_timezone?: string
          id?: string
          location_url?: string | null
          organizer_id?: string
          rsvp_deadline?: string
          slug?: string
          starts_at?: string
          status?: Database["public"]["Enums"]["event_status_enum"]
          title?: string
          updated_at?: string
          venue_name?: string | null
          visibility_mode?: Database["public"]["Enums"]["event_visibility_enum"]
        }
        Relationships: [
          {
            foreignKeyName: "events_organizer_id_fkey"
            columns: ["organizer_id"]
            isOneToOne: false
            referencedRelation: "organizer_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      guests: {
        Row: {
          auth_user_id: string | null
          created_at: string
          email: string
          full_name: string
          id: string
          updated_at: string
        }
        Insert: {
          auth_user_id?: string | null
          created_at?: string
          email: string
          full_name: string
          id?: string
          updated_at?: string
        }
        Update: {
          auth_user_id?: string | null
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
      headcount_increase_requests: {
        Row: {
          id: string
          invitation_id: string
          note: string | null
          requested_additional_heads: number
          requested_at: string
          review_reason: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: Database["public"]["Enums"]["hir_status_enum"]
        }
        Insert: {
          id?: string
          invitation_id: string
          note?: string | null
          requested_additional_heads: number
          requested_at?: string
          review_reason?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["hir_status_enum"]
        }
        Update: {
          id?: string
          invitation_id?: string
          note?: string | null
          requested_additional_heads?: number
          requested_at?: string
          review_reason?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["hir_status_enum"]
        }
        Relationships: [
          {
            foreignKeyName: "headcount_increase_requests_invitation_id_fkey"
            columns: ["invitation_id"]
            isOneToOne: false
            referencedRelation: "invitations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "headcount_increase_requests_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "organizer_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      invitation_designs: {
        Row: {
          created_at: string
          design_type: Database["public"]["Enums"]["design_type_enum"]
          event_id: string
          html_storage_path: string | null
          id: string
          scan_id: string | null
          updated_at: string
          validated_at: string | null
          validation_notes: string | null
          validation_status:
            | Database["public"]["Enums"]["design_validation_status_enum"]
            | null
        }
        Insert: {
          created_at?: string
          design_type: Database["public"]["Enums"]["design_type_enum"]
          event_id: string
          html_storage_path?: string | null
          id?: string
          scan_id?: string | null
          updated_at?: string
          validated_at?: string | null
          validation_notes?: string | null
          validation_status?:
            | Database["public"]["Enums"]["design_validation_status_enum"]
            | null
        }
        Update: {
          created_at?: string
          design_type?: Database["public"]["Enums"]["design_type_enum"]
          event_id?: string
          html_storage_path?: string | null
          id?: string
          scan_id?: string | null
          updated_at?: string
          validated_at?: string | null
          validation_notes?: string | null
          validation_status?:
            | Database["public"]["Enums"]["design_validation_status_enum"]
            | null
        }
        Relationships: [
          {
            foreignKeyName: "invitation_designs_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: true
            referencedRelation: "events"
            referencedColumns: ["id"]
          },
        ]
      }
      invitation_images: {
        Row: {
          caption: string | null
          created_at: string
          event_id: string
          id: string
          sort_order: number
          storage_path: string
        }
        Insert: {
          caption?: string | null
          created_at?: string
          event_id: string
          id?: string
          sort_order: number
          storage_path: string
        }
        Update: {
          caption?: string | null
          created_at?: string
          event_id?: string
          id?: string
          sort_order?: number
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "invitation_images_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "events"
            referencedColumns: ["id"]
          },
        ]
      }
      invitations: {
        Row: {
          checked_in_count: number
          created_at: string
          dietary_preference: string | null
          event_id: string
          guest_id: string
          id: string
          invited_at: string | null
          invited_by: string | null
          max_party_size: number
          party_size: number
          responded_at: string | null
          special_requests: string | null
          status: Database["public"]["Enums"]["invitation_status_enum"]
          updated_at: string
          waitlisted_at: string | null
        }
        Insert: {
          checked_in_count?: number
          created_at?: string
          dietary_preference?: string | null
          event_id: string
          guest_id: string
          id?: string
          invited_at?: string | null
          invited_by?: string | null
          max_party_size?: number
          party_size?: number
          responded_at?: string | null
          special_requests?: string | null
          status?: Database["public"]["Enums"]["invitation_status_enum"]
          updated_at?: string
          waitlisted_at?: string | null
        }
        Update: {
          checked_in_count?: number
          created_at?: string
          dietary_preference?: string | null
          event_id?: string
          guest_id?: string
          id?: string
          invited_at?: string | null
          invited_by?: string | null
          max_party_size?: number
          party_size?: number
          responded_at?: string | null
          special_requests?: string | null
          status?: Database["public"]["Enums"]["invitation_status_enum"]
          updated_at?: string
          waitlisted_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invitations_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_guest_id_fkey"
            columns: ["guest_id"]
            isOneToOne: false
            referencedRelation: "guests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "organizer_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      org_settings: {
        Row: {
          created_at: string
          default_capacity_ceiling: number
          default_timezone: string
          id: string
          malware_sandbox_enabled: boolean
          org_name: string
          self_registration_gate_enabled: boolean
          sender_domain: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          default_capacity_ceiling?: number
          default_timezone?: string
          id?: string
          malware_sandbox_enabled?: boolean
          org_name?: string
          self_registration_gate_enabled?: boolean
          sender_domain?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          default_capacity_ceiling?: number
          default_timezone?: string
          id?: string
          malware_sandbox_enabled?: boolean
          org_name?: string
          self_registration_gate_enabled?: boolean
          sender_domain?: string
          updated_at?: string
        }
        Relationships: []
      }
      organizer_profiles: {
        Row: {
          created_at: string
          email: string
          full_name: string
          id: string
          status: Database["public"]["Enums"]["organizer_status_enum"]
          updated_at: string
        }
        Insert: {
          created_at?: string
          email: string
          full_name: string
          id: string
          status?: Database["public"]["Enums"]["organizer_status_enum"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          status?: Database["public"]["Enums"]["organizer_status_enum"]
          updated_at?: string
        }
        Relationships: []
      }
      reminder_schedules: {
        Row: {
          days_before_event: number
          enabled: boolean
          event_id: string
          id: string
          last_sent_at: string | null
          send_time_of_day: string
        }
        Insert: {
          days_before_event: number
          enabled?: boolean
          event_id: string
          id?: string
          last_sent_at?: string | null
          send_time_of_day?: string
        }
        Update: {
          days_before_event?: number
          enabled?: boolean
          event_id?: string
          id?: string
          last_sent_at?: string | null
          send_time_of_day?: string
        }
        Relationships: [
          {
            foreignKeyName: "reminder_schedules_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "events"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      admit_public_rsvp: {
        Args: { p_email: string; p_event_slug: string; p_full_name: string }
        Returns: {
          checked_in_count: number
          created_at: string
          dietary_preference: string | null
          event_id: string
          guest_id: string
          id: string
          invited_at: string | null
          invited_by: string | null
          max_party_size: number
          party_size: number
          responded_at: string | null
          special_requests: string | null
          status: Database["public"]["Enums"]["invitation_status_enum"]
          updated_at: string
          waitlisted_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "invitations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      decide_attendee: {
        Args: {
          p_actor_id: string
          p_attendee_id: string
          p_decision: string
          p_override_capacity?: boolean
          p_reason?: string
        }
        Returns: Json
      }
      decide_headcount_request: {
        Args: {
          p_actor_id: string
          p_decision: string
          p_reason?: string
          p_request_id: string
        }
        Returns: Json
      }
      is_event_guest: { Args: { e_id: string }; Returns: boolean }
      is_event_organizer: { Args: { e_id: string }; Returns: boolean }
      is_event_staff: { Args: { e_id: string }; Returns: boolean }
      is_guest: { Args: { g_id: string }; Returns: boolean }
      promote_waitlist_fifo: {
        Args: { p_event_id: string; p_max_promotions?: number }
        Returns: {
          event_id: string
          guest_id: string
          id: string
        }[]
      }
      record_attendee_check_in: {
        Args: {
          p_actor_id: string
          p_actor_type: Database["public"]["Enums"]["audit_actor_type_enum"]
          p_attendee_id: string
          p_auth_user_id: string
          p_event_id: string
        }
        Returns: Json
      }
    }
    Enums: {
      attendee_status_enum: "pending" | "approved" | "rejected"
      audit_actor_type_enum: "organizer" | "guest" | "check_in_staff" | "system"
      checkin_assignment_status_enum: "invited" | "active" | "revoked"
      design_type_enum: "images" | "html"
      design_validation_status_enum: "pending" | "passed" | "failed"
      email_log_status_enum: "queued" | "sent" | "failed"
      event_status_enum: "draft" | "published" | "closed" | "archived"
      event_visibility_enum: "open_registration" | "invite_only"
      hir_status_enum: "pending" | "approved" | "rejected"
      invitation_status_enum:
        | "pending"
        | "accepted"
        | "declined"
        | "tentative"
        | "waitlisted"
      organizer_status_enum: "pending" | "active"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      attendee_status_enum: ["pending", "approved", "rejected"],
      audit_actor_type_enum: ["organizer", "guest", "check_in_staff", "system"],
      checkin_assignment_status_enum: ["invited", "active", "revoked"],
      design_type_enum: ["images", "html"],
      design_validation_status_enum: ["pending", "passed", "failed"],
      email_log_status_enum: ["queued", "sent", "failed"],
      event_status_enum: ["draft", "published", "closed", "archived"],
      event_visibility_enum: ["open_registration", "invite_only"],
      hir_status_enum: ["pending", "approved", "rejected"],
      invitation_status_enum: [
        "pending",
        "accepted",
        "declined",
        "tentative",
        "waitlisted",
      ],
      organizer_status_enum: ["pending", "active"],
    },
  },
} as const
